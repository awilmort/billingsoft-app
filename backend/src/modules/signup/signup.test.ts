import { apiErrorBodySchema, signupResponseSchema, TRIAL_DAYS } from '@billingsoft/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { browserHeaders, buildTestApp, marketingHeaders } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { createOrganization, createUser } from '../../../test/fixtures';
import { CLIENT_IP_HEADER } from '../../middleware/edge';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';

useTestDatabase();

const SIGNUP = {
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000001',
  address: 'Calle El Conde 1, Santo Domingo',
  plan: 'pro',
  billingInterval: 'annual',
  admin: { name: 'Ana Pérez', email: 'ana@hotel.example' },
};

const submit = (app: ReturnType<typeof buildTestApp>['app'], body: object, ip = '203.0.113.30') =>
  request(app).post('/api/signup').set(marketingHeaders).set(CLIENT_IP_HEADER, ip).send(body);

describe('POST /api/signup', () => {
  it('starts a free trial of the chosen plan, in the DGII test environment', async () => {
    const { app, clock } = buildTestApp();

    const res = await submit(app, SIGNUP);

    expect(res.status).toBe(201);
    expect(signupResponseSchema.parse(res.body)).toEqual({ email: 'ana@hotel.example' });
    const organization = await Organization.findOne({ rnc: SIGNUP.rnc });
    expect(organization).toMatchObject({
      razonSocial: 'Hotel Ejemplo SRL',
      plan: 'pro',
      billingInterval: 'annual',
      ambiente: 'testecf',
      onboardingStatus: 'pending',
      isActive: true,
    });
    expect(organization!.trialEndsAt!.toISOString()).toBe(
      new Date(clock.now().getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(organization!.partnerId).toBeUndefined();
  });

  it('makes the person its owner and emails them the link to choose a password', async () => {
    const { app, outbox } = buildTestApp();

    await submit(app, SIGNUP);

    const organization = await Organization.findOne({ rnc: SIGNUP.rnc });
    const memberships = await OrganizationMembership.find({ organizationId: organization!._id });
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ isOrgOwner: true, isActive: true });
    await Promise.resolve();
    expect(outbox.latestTokenFor('ana@hotel.example')).toBeTruthy();
  });

  it('records the sign-up in the Organization’s audit trail', async () => {
    const { app } = buildTestApp();

    await submit(app, SIGNUP);

    const organization = await Organization.findOne({ rnc: SIGNUP.rnc });
    const events = await runWithTenant(organization!._id, () => AuditEvent.find().lean());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: 'system:signup',
      action: 'organization.signed_up',
      details: { rnc: SIGNUP.rnc, plan: 'pro', billingInterval: 'annual' },
    });
  });

  it('refuses an RNC that already has an Organization, creating nothing', async () => {
    const { app, outbox } = buildTestApp();
    await createOrganization(SIGNUP.rnc);

    const res = await submit(app, SIGNUP);

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('rnc');
    expect(await Organization.countDocuments()).toBe(1);
    expect(outbox.messages).toHaveLength(0);
  });

  it('refuses an e-mail that already has an account: it never attaches someone else to a new Organization', async () => {
    const { app, outbox } = buildTestApp();
    await createUser('ana@hotel.example');

    const res = await submit(app, SIGNUP);

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('admin.email');
    expect(await Organization.countDocuments()).toBe(0);
    expect(await OrganizationMembership.countDocuments()).toBe(0);
    expect(outbox.messages).toHaveLength(0);
  });

  it.each([
    ['a plan outside the catalog', { plan: 'standard' }],
    ['a custom plan, which is quoted, not chosen', { plan: 'custom' }],
    ['the partner plan, which an operator assigns', { plan: 'partner' }],
    ['a missing plan', { plan: undefined }],
    ['an unknown billing interval', { billingInterval: 'weekly' }],
    ['a missing address', { address: '' }],
    ['a malformed RNC', { rnc: '12' }],
    ['an invalid e-mail', { admin: { name: 'Ana', email: 'no' } }],
  ])('refuses %s, creating nothing', async (_case, change) => {
    const { app } = buildTestApp();

    const res = await submit(app, { ...SIGNUP, ...change });

    expect(res.status).toBe(400);
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('cannot be used to choose the environment, a trial length or a partner', async () => {
    const { app } = buildTestApp();

    await submit(app, {
      ...SIGNUP,
      ambiente: 'ecf',
      trialEndsAt: '2099-01-01T00:00:00.000Z',
      partnerId: '0123456789abcdef01234567',
    });

    const organization = await Organization.findOne({ rnc: SIGNUP.rnc });
    expect(organization).toMatchObject({ ambiente: 'testecf' });
    expect(organization!.trialEndsAt!.getUTCFullYear()).toBe(2026);
    expect(organization!.partnerId).toBeUndefined();
  });

  it('rate-limits a burst from one client, not from others', async () => {
    const { app } = buildTestApp();

    for (let n = 0; n < 5; n++) await submit(app, { ...SIGNUP, rnc: '12' });
    const limited = await submit(app, SIGNUP);

    expect(limited.status).toBe(429);
    expect(await Organization.countDocuments()).toBe(0);
    expect((await submit(app, SIGNUP, '203.0.113.31')).status).toBe(201);
  });

  it('answers to the marketing site alone', async () => {
    const { app } = buildTestApp();

    const fromDashboard = await request(app).post('/api/signup').set(browserHeaders).send(SIGNUP);

    expect(fromDashboard.status).toBe(403);
    expect(await Organization.countDocuments()).toBe(0);
  });
});
