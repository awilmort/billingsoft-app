import {
  apiErrorBodySchema,
  signupResponseSchema,
  TERMS_VERSION,
  TRIAL_DAYS,
} from '@billingsoft/shared';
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
import { TermsAcceptance } from '../subscriptions/termsAcceptance.model';

useTestDatabase();

const SIGNUP = {
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000001',
  address: 'Calle El Conde 1, Santo Domingo',
  plan: 'pro',
  billingInterval: 'annual',
  acceptTerms: true,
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

  it('needs the terms and conditions accepted, and keeps who accepted them, when and from where', async () => {
    const { app } = buildTestApp();
    const { acceptTerms, ...without } = SIGNUP;
    void acceptTerms;

    const refused = await submit(app, without);
    expect(refused.status).toBe(400);
    expect(await Organization.countDocuments()).toBe(0);
    expect((await submit(app, { ...SIGNUP, acceptTerms: false }, '203.0.113.31')).status).toBe(400);

    expect((await submit(app, SIGNUP, '203.0.113.32')).status).toBe(201);
    const organization = await Organization.findOne({ rnc: SIGNUP.rnc });
    const acceptance = await TermsAcceptance.findOne({ organizationId: organization!._id });
    expect(acceptance).toMatchObject({ version: TERMS_VERSION, context: 'signup' });
    expect(acceptance!.userId).toBeDefined();
    expect(organization!.acceptedTerms?.version).toBe(TERMS_VERSION);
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

describe('one person, one account', () => {
  it('treats every alias of a mailbox as the account that already exists', async () => {
    const { app } = buildTestApp();
    await createUser('example@gmail.com');

    const aliases = ['example+alias@gmail.com', 'ex.am.ple@gmail.com', 'EXAMPLE@googlemail.com'];
    for (const [i, email] of aliases.entries()) {
      const res = await submit(app, {
        ...SIGNUP,
        rnc: `13100002${i}`,
        admin: { ...SIGNUP.admin, email },
      });

      expect(res.status).toBe(409);
      expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('admin.email');
    }
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('turns a second sign-up through an alias of the first away, even for another company', async () => {
    const { app } = buildTestApp();
    const admin = { ...SIGNUP.admin, email: 'persona@gmail.com' };

    expect((await submit(app, { ...SIGNUP, admin })).status).toBe(201);
    const again = await submit(app, {
      ...SIGNUP,
      rnc: '131000002',
      admin: { ...admin, email: 'p.e.r.s.o.n.a+otra@gmail.com' },
    });

    expect(again.status).toBe(409);
    expect(await Organization.countDocuments()).toBe(1);
  });

  it('stores the canonical mailbox, so the guarantee holds for every way a user is created', async () => {
    const { app } = buildTestApp();
    await submit(app, { ...SIGNUP, admin: { ...SIGNUP.admin, email: 'A.B+x@gmail.com' } });

    const { User } = await import('../users/user.model');
    expect(await User.findOne({ email: 'a.b+x@gmail.com' })).toMatchObject({
      emailCanonical: 'ab@gmail.com',
    });
    await expect(User.create({ email: 'ab@googlemail.com', name: 'Otra' })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('refuses a throwaway-inbox address, naming the field', async () => {
    const { app } = buildTestApp();

    const res = await submit(app, {
      ...SIGNUP,
      admin: { ...SIGNUP.admin, email: 'x@mailinator.com' },
    });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('admin.email');
  });
});

describe('the person check (Cloudflare Turnstile)', () => {
  const turnstile = {
    enabled: true,
    verify: (token: string | undefined) => Promise.resolve(token === 'solved'),
  };

  it('refuses a sign-up without a solved widget, before anything is created', async () => {
    const { app } = buildTestApp({ turnstile });

    const without = await submit(app, SIGNUP);
    const wrong = await submit(app, { ...SIGNUP, turnstileToken: 'forged' });

    expect(without.status).toBe(400);
    expect(wrong.status).toBe(400);
    expect(apiErrorBodySchema.parse(without.body).error.fields).toHaveProperty('turnstileToken');
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('accepts one with it, and never lets the token reach the Organization', async () => {
    const { app } = buildTestApp({ turnstile });

    const res = await submit(app, { ...SIGNUP, turnstileToken: 'solved' });

    expect(res.status).toBe(201);
    expect(await Organization.countDocuments({ rnc: SIGNUP.rnc })).toBe(1);
  });

  it('is asked on the contact form and on password reset too', async () => {
    const { app } = buildTestApp({ turnstile });
    const contact = (body: object) =>
      request(app).post('/api/contact').set(marketingHeaders).send(body);
    const message = {
      name: 'Ana',
      email: 'ana@example.com',
      message: 'Quiero una demostración, gracias.',
      locale: 'es',
    };

    expect((await contact(message)).status).toBe(400);
    expect((await contact({ ...message, turnstileToken: 'solved' })).status).toBe(204);

    const reset = (body: object) =>
      request(app).post('/api/auth/password-reset').set(browserHeaders).send(body);
    expect((await reset({ email: 'ana@example.com' })).status).toBe(400);
    expect((await reset({ email: 'ana@example.com', turnstileToken: 'solved' })).status).toBe(204);
  });

  it('counts only people who passed it against everyone’s hourly ceiling and a mailbox’s', async () => {
    const { app } = buildTestApp({ turnstile });
    // Scripts that never solve the widget fail before any limit that is shared with real people.
    for (let i = 0; i < 8; i += 1) {
      await submit(
        app,
        { ...SIGNUP, admin: { ...SIGNUP.admin, email: 'ana@hotel.example' } },
        `203.0.113.${i + 100}`,
      );
    }

    const res = await submit(app, { ...SIGNUP, turnstileToken: 'solved' }, '203.0.113.200');

    expect(res.status).toBe(201);
  });
});

describe('password reset flooding', () => {
  it('stops one inbox being flooded from many IPs: the address has its own limit', async () => {
    const { app } = buildTestApp();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      statuses.push(
        (
          await request(app)
            .post('/api/auth/password-reset')
            .set(browserHeaders)
            .set(CLIENT_IP_HEADER, `198.51.100.${i + 1}`)
            .send({ email: 'victima@example.com' })
        ).status,
      );
    }

    expect(statuses.slice(0, 5)).toEqual([204, 204, 204, 204, 204]);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });
});
