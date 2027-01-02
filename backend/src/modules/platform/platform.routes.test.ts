import {
  apiErrorBodySchema,
  certificationStateSchema,
  createOrganizationResponseSchema,
  meResponseSchema,
  PERMISSIONS,
  platformMeResponseSchema,
  platformOrganizationListResponseSchema,
  platformOrganizationResponseSchema,
  partnerStatementResponseSchema,
  subscriptionResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adminHeaders,
  browserHeaders,
  buildTestApp,
  type TestClock,
  type TestOutbox,
} from '../../../test/app';
import { setTestPrices } from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import {
  addMembership,
  createOperator,
  createOrganization,
  createRole,
  createUser,
  PASSWORD,
} from '../../../test/fixtures';
import { loginToDashboard, sessionCookie, sessionTokenFrom } from '../../../test/session';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { BASE_LOCK_MS, MAX_FAILED_LOGINS } from '../auth/lockout';
import { Certificate } from '../certificates/certificate.model';
import { Certification, SetDocument } from '../certification/certification.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { retainUntil } from '../documents/retention';
import { ReceivedDocument } from '../receiving/receivedDocument.model';
import { Sequence } from '../sequences/sequence.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role } from '../roles/role.model';
import { Session } from '../sessions/session.model';
import { User } from '../users/user.model';
import { WebhookDeliveryRecord, WebhookEndpoint } from '../webhooks/webhook.model';
import { PlatformAuditEvent } from './platformAuditEvent.model';
import { PlatformUser } from './platformUser.model';

useTestDatabase();

const OPERATOR_EMAIL = 'ops@billingsoft.net';
const HOUR = 60 * 60 * 1000;

let app: Express;
let outbox: TestOutbox;
let clock: TestClock;
let operatorId: Types.ObjectId;

beforeEach(async () => {
  await setTestPrices();
  ({ app, outbox, clock } = buildTestApp());
  operatorId = await createOperator(OPERATOR_EMAIL);
});

const errorOf = (res: { body: unknown }) => apiErrorBodySchema.parse(res.body).error;

const platformLogin = (body: object) =>
  request(app).post('/api/platform/auth/login').set(adminHeaders).send(body);

async function loginOperator(): Promise<string> {
  const res = await platformLogin({ email: OPERATOR_EMAIL, password: PASSWORD });
  expect(res.status).toBe(204);
  return sessionTokenFrom(res)!;
}

const asOperator = (token: string) => ({
  get: (path: string) =>
    request(app).get(`/api/platform${path}`).set(adminHeaders).set('Cookie', sessionCookie(token)),
  post: (path: string, body: object) =>
    request(app)
      .post(`/api/platform${path}`)
      .set(adminHeaders)
      .set('Cookie', sessionCookie(token))
      .send(body),
  patch: (path: string, body: object) =>
    request(app)
      .patch(`/api/platform${path}`)
      .set(adminHeaders)
      .set('Cookie', sessionCookie(token))
      .send(body),
  delete: (path: string) =>
    request(app)
      .delete(`/api/platform${path}`)
      .set(adminHeaders)
      .set('Cookie', sessionCookie(token)),
});

const NEW_ORGANIZATION = {
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000001',
  plan: 'essential',
  address: 'Calle El Conde 1, Santo Domingo',
  admin: { name: 'Ana Admin', email: 'ana@hotel.example' },
};

// Two-step verification, optional for operators as for users, is covered for both surfaces in
// auth/twoFactor.routes.test.ts.
describe('platform login', () => {
  it('opens a host-only session with the right password', async () => {
    const res = await platformLogin({ email: OPERATOR_EMAIL, password: PASSWORD });

    expect(res.status).toBe(204);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^__Host-bs_session=[\w-]{43};.*HttpOnly.*Secure.*SameSite=Lax/);
    expect(cookie).not.toMatch(/Domain=/i);

    const me = await asOperator(sessionTokenFrom(res)!).get('/me');
    expect(platformMeResponseSchema.parse(me.body)).toEqual({
      operator: {
        id: String(operatorId),
        email: OPERATOR_EMAIL,
        name: 'Operadora',
        totpEnabled: false,
      },
    });
  });

  it('answers a wrong password and an unknown operator identically', async () => {
    const wrongPassword = await platformLogin({
      email: OPERATOR_EMAIL,
      password: 'not the password!!',
    });
    const unknown = await platformLogin({ email: 'nadie@billingsoft.net', password: PASSWORD });

    for (const res of [wrongPassword, unknown]) {
      expect(res.status).toBe(401);
      expect(errorOf(res)).toEqual({
        code: 'UNAUTHENTICATED',
        message: 'Correo o contraseña incorrectos.',
      });
      expect(sessionTokenFrom(res)).toBeUndefined();
    }
  });

  it(`locks the operator after ${MAX_FAILED_LOGINS} wrong passwords`, async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await platformLogin({ email: OPERATOR_EMAIL, password: 'not the password!!' });
    }

    expect((await platformLogin({ email: OPERATOR_EMAIL, password: PASSWORD })).status).toBe(429);
    clock.advance(BASE_LOCK_MS);
    expect((await platformLogin({ email: OPERATOR_EMAIL, password: PASSWORD })).status).toBe(204);
  });

  it('refuses a deactivated operator, and ends their open sessions', async () => {
    const token = await loginOperator();
    await PlatformUser.updateOne({ _id: operatorId }, { isActive: false });

    expect((await asOperator(token).get('/me')).status).toBe(401);
    expect((await platformLogin({ email: OPERATOR_EMAIL, password: PASSWORD })).status).toBe(401);
  });

  it('ends the session after 12 hours, however much it is used', async () => {
    const token = await loginOperator();

    for (let hour = 0; hour < 11; hour++) {
      clock.advance(HOUR);
      expect((await asOperator(token).get('/me')).status).toBe(200);
    }
    clock.advance(HOUR);
    expect((await asOperator(token).get('/me')).status).toBe(401);
  });

  it('records every login in the audit log', async () => {
    await loginOperator();

    const events = await PlatformAuditEvent.find();
    expect(events.map((event) => [String(event.actorId), event.action])).toEqual([
      [String(operatorId), 'platform.login'],
    ]);
  });

  it('logs out', async () => {
    const token = await loginOperator();

    expect((await asOperator(token).post('/auth/logout', {})).status).toBe(204);
    expect((await asOperator(token).get('/me')).status).toBe(401);
  });
});

describe('surface isolation', () => {
  it("never lets a dashboard user's session reach a platform route", async () => {
    await createUser('ana@example.com');
    const userToken = await loginToDashboard(app, 'ana@example.com');
    const org = await createOrganization('101000001');
    const asUser = asOperator(userToken);

    expect((await asUser.get('/me')).status).toBe(401);
    expect((await asUser.get('/organizations')).status).toBe(401);
    expect((await asUser.get(`/organizations/${String(org)}`)).status).toBe(401);
    expect((await asUser.post('/organizations', NEW_ORGANIZATION)).status).toBe(401);
    expect((await asUser.patch(`/organizations/${String(org)}`, { isActive: false })).status).toBe(
      401,
    );
    expect(await Organization.countDocuments()).toBe(1);
  });

  it("never lets an operator's session reach a dashboard route", async () => {
    const token = await loginOperator();
    const asDashboard = (method: 'get' | 'post', path: string) =>
      request(app)[method](`/api${path}`).set(browserHeaders).set('Cookie', sessionCookie(token));

    expect((await asDashboard('get', '/me')).status).toBe(401);
    expect((await asDashboard('get', '/permissions')).status).toBe(401);
    expect(
      (
        await asDashboard('post', '/auth/active-organization').send({
          organizationId: String(await createOrganization('101000001')),
        })
      ).status,
    ).toBe(401);
    // Recognizing it as nobody, the dashboard never deleted it: it still works on its own surface.
    expect((await asOperator(token).get('/me')).status).toBe(200);
  });

  it("refuses platform requests from the dashboard's origin, and vice versa (CSRF)", async () => {
    const fromDashboard = await request(app)
      .post('/api/platform/auth/login')
      .set(browserHeaders)
      .send({ email: OPERATOR_EMAIL, password: PASSWORD });
    const fromAdmin = await request(app)
      .post('/api/auth/login')
      .set(adminHeaders)
      .send({ email: 'ana@example.com', password: PASSWORD });

    expect(fromDashboard.status).toBe(403);
    expect(fromAdmin.status).toBe(403);
  });

  it('answers unauthenticated platform requests with 401', async () => {
    const res = await request(app).get('/api/platform/organizations').set(adminHeaders);
    expect(res.status).toBe(401);
  });
});

describe('POST /api/platform/organizations (provisioning)', () => {
  it('creates the Organization, its default roles and its owner admin in one call', async () => {
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', NEW_ORGANIZATION);

    expect(res.status).toBe(201);
    const body = createOrganizationResponseSchema.parse(res.body);
    expect(body.organization).toMatchObject({
      razonSocial: 'Hotel Ejemplo SRL',
      rnc: '131000001',
      plan: 'essential',
      address: 'Calle El Conde 1, Santo Domingo',
      ambiente: 'testecf',
      onboardingStatus: 'pending',
      isActive: true,
    });
    expect(body.admin).toEqual({ email: 'ana@hotel.example', invited: true });

    const organizationId = body.organization.id;
    const roles = await runAsPlatform(
      { reason: 'test', actor: 'test', logger: pino({ level: 'silent' }) },
      () => Role.find({ organizationId }).sort({ name: 1 }),
    );
    expect(roles.map((role) => [role.name, [...role.permissions], role.isSystem])).toEqual([
      ['admin', ['billing.access'], true],
      ['staff', ['billing.invoices.view', 'billing.received.view', 'billing.reports.view'], true],
    ]);

    const admin = await User.findOne({ email: 'ana@hotel.example' });
    const membership = await OrganizationMembership.findOne({ userId: admin!._id });
    expect(membership).toMatchObject({ isOrgOwner: true, isActive: true });
    expect(String(membership!.organizationId)).toBe(organizationId);
    expect(String(membership!.roleId)).toBe(String(roles[0]!._id));
  });

  it('provisions it on the plan and billing interval given, monthly by default', async () => {
    const token = await loginOperator();

    const annual = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      plan: 'max',
      billingInterval: 'annual',
    });
    const monthly = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      rnc: '131000002',
      admin: { name: 'Beto', email: 'beto@hotel.example' },
    });

    expect(createOrganizationResponseSchema.parse(annual.body).organization).toMatchObject({
      plan: 'max',
      billingInterval: 'annual',
    });
    expect(createOrganizationResponseSchema.parse(monthly.body).organization).toMatchObject({
      plan: 'essential',
      billingInterval: 'monthly',
    });
  });

  it('refuses a partner that pays by the year: a partner is charged monthly', async () => {
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      plan: 'partner',
      billingInterval: 'annual',
    });

    expect(res.status).toBe(400);
    expect(errorOf(res).fields).toHaveProperty('billingInterval');
    expect(await Organization.countDocuments({ rnc: NEW_ORGANIZATION.rnc })).toBe(0);
  });

  it('refuses a plan that is not in the catalog', async () => {
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      plan: 'standard',
    });

    expect(res.status).toBe(400);
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('lets the seeded admin set a password from the emailed link and sign in to the dashboard', async () => {
    const token = await loginOperator();
    await asOperator(token).post('/organizations', NEW_ORGANIZATION);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.text).toContain('Hotel Ejemplo SRL');
    expect(outbox.messages[0]!.text).toContain('http://app.localhost:3000/activar-cuenta?token=');

    const setup = await request(app)
      .post('/api/auth/account-setup/confirm')
      .set(browserHeaders)
      .send({ token: outbox.latestTokenFor('ana@hotel.example'), newPassword: PASSWORD });
    expect(setup.status).toBe(204);

    const adminToken = await loginToDashboard(app, 'ana@hotel.example');
    const me = meResponseSchema.parse(
      (
        await request(app)
          .get('/api/me')
          .set(browserHeaders)
          .set('Cookie', sessionCookie(adminToken))
      ).body,
    );
    expect(me.user.emailVerified).toBe(true);
    expect(me.activeOrganization).toMatchObject({
      razonSocial: 'Hotel Ejemplo SRL',
      role: { name: 'admin', isSystem: true },
      isOrgOwner: true,
      permissions: [...PERMISSIONS],
    });
  });

  it('accepts each account-setup link once, and only for its purpose', async () => {
    const token = await loginOperator();
    await asOperator(token).post('/organizations', NEW_ORGANIZATION);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    const link = outbox.latestTokenFor('ana@hotel.example');
    const confirm = (path: string) =>
      request(app).post(path).set(browserHeaders).send({ token: link, newPassword: PASSWORD });

    expect((await confirm('/api/auth/password-reset/confirm')).status).toBe(400);
    expect((await confirm('/api/auth/account-setup/confirm')).status).toBe(204);
    expect((await confirm('/api/auth/account-setup/confirm')).status).toBe(400);
  });

  it('expires the account-setup link after 72 hours', async () => {
    const token = await loginOperator();
    await asOperator(token).post('/organizations', NEW_ORGANIZATION);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));

    clock.advance(72 * HOUR);
    const res = await request(app)
      .post('/api/auth/account-setup/confirm')
      .set(browserHeaders)
      .send({ token: outbox.latestTokenFor('ana@hotel.example'), newPassword: PASSWORD });
    expect(res.status).toBe(400);
  });

  it('gives an existing user the membership instead of a second account', async () => {
    const existing = await createUser('ana@hotel.example');
    const other = await createOrganization('101000001');
    await addMembership(existing, other, await createRole(other, 'staff', []));
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', NEW_ORGANIZATION);

    expect(createOrganizationResponseSchema.parse(res.body).admin).toEqual({
      email: 'ana@hotel.example',
      invited: false,
    });
    expect(await User.countDocuments({ email: 'ana@hotel.example' })).toBe(1);
    expect(await OrganizationMembership.countDocuments({ userId: existing })).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(outbox.messages).toHaveLength(0);
  });

  it('refuses a duplicate RNC and creates nothing at all', async () => {
    const token = await loginOperator();
    await asOperator(token).post('/organizations', NEW_ORGANIZATION);
    const counts = async () => ({
      organizations: await Organization.countDocuments(),
      users: await User.countDocuments(),
      memberships: await OrganizationMembership.countDocuments(),
      audit: await PlatformAuditEvent.countDocuments({ action: 'organization.create' }),
    });
    const before = await counts();

    const res = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      razonSocial: 'Otra',
      admin: { name: 'Otro', email: 'otro@example.com' },
    });

    expect(res.status).toBe(409);
    expect(errorOf(res)).toMatchObject({
      code: 'CONFLICT',
      fields: { rnc: 'Ya existe una organización con ese RNC.' },
    });
    expect(await counts()).toEqual(before);
  });

  it('refuses a deactivated user as the admin, creating no Organization', async () => {
    await createUser('ana@hotel.example');
    await User.updateOne({ email: 'ana@hotel.example' }, { isActive: false });
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', NEW_ORGANIZATION);

    expect(res.status).toBe(409);
    expect(errorOf(res).fields).toHaveProperty(['admin.email']);
    expect(await Organization.countDocuments()).toBe(0);
  });

  it('validates the request', async () => {
    const token = await loginOperator();

    const res = await asOperator(token).post('/organizations', {
      ...NEW_ORGANIZATION,
      rnc: '123',
      admin: { name: '', email: 'not-an-email' },
    });

    expect(res.status).toBe(400);
    expect(Object.keys(errorOf(res).fields!).sort()).toEqual(['admin.email', 'admin.name', 'rnc']);
  });

  it('records who created it in the audit log', async () => {
    const token = await loginOperator();
    const res = await asOperator(token).post('/organizations', NEW_ORGANIZATION);
    const organizationId = createOrganizationResponseSchema.parse(res.body).organization.id;

    const event = await PlatformAuditEvent.findOne({ action: 'organization.create' });
    expect(String(event!.actorId)).toBe(String(operatorId));
    expect(String(event!.organizationId)).toBe(organizationId);
    expect(event!.details).toMatchObject({ rnc: '131000001', razonSocial: 'Hotel Ejemplo SRL' });
  });
});

describe('reading Organizations', () => {
  it('lists every Organization, newest first', async () => {
    const older = await createOrganization('101000001', 'Primera');
    await Organization.updateOne({ _id: older }, { createdAt: new Date('2026-01-01') });
    await createOrganization('101000002', 'Segunda');
    const token = await loginOperator();

    const res = await asOperator(token).get('/organizations');

    expect(
      platformOrganizationListResponseSchema
        .parse(res.body)
        .organizations.map((org) => org.razonSocial),
    ).toEqual(['Segunda', 'Primera']);
  });

  it('shows whom to write to: its owner’s email, and the billing email when one is set', async () => {
    const token = await loginOperator();
    const created = createOrganizationResponseSchema.parse(
      (await asOperator(token).post('/organizations', NEW_ORGANIZATION)).body,
    ).organization;
    // The owner is who signed it up; nothing else was ever typed in.
    expect(created).toMatchObject({
      ownerEmail: 'ana@hotel.example',
      contactEmail: 'ana@hotel.example',
    });

    const listed = platformOrganizationListResponseSchema
      .parse((await asOperator(token).get('/organizations')).body)
      .organizations.find((org) => org.id === created.id);
    expect(listed).toMatchObject({ ownerEmail: 'ana@hotel.example' });

    await Organization.updateOne({ _id: created.id }, { 'billing.email': 'cobros@hotel.example' });
    const read = platformOrganizationResponseSchema.parse(
      (await asOperator(token).get(`/organizations/${created.id}`)).body,
    ).organization;
    expect(read).toMatchObject({
      ownerEmail: 'ana@hotel.example',
      contactEmail: 'cobros@hotel.example',
    });
  });

  it('reads one by id, and answers 404 for an unknown or malformed id', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const token = await loginOperator();

    const found = await asOperator(token).get(`/organizations/${String(org)}`);
    expect(platformOrganizationResponseSchema.parse(found.body).organization.razonSocial).toBe(
      'Primera',
    );
    expect((await asOperator(token).get('/organizations/0123456789abcdef01234567')).status).toBe(
      404,
    );
    expect((await asOperator(token).get('/organizations/nope')).status).toBe(404);
  });
});

describe('GET /api/platform/organizations/:id/subscription', () => {
  it('reports the Organization’s plan and what it has used this month, for the operator who bills it', async () => {
    const org = await createOrganization('101000001', 'Primera');
    await Organization.updateOne(
      { _id: org },
      { plan: 'pro', billingInterval: 'annual', trialEndsAt: new Date('2026-10-01T00:00:00Z') },
    );
    const token = await loginOperator();

    const res = await asOperator(token).get(`/organizations/${String(org)}/subscription`);

    expect(res.status).toBe(200);
    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      plan: 'pro',
      billingInterval: 'annual',
      // Nothing paid, and the trial ended: BillingSoft does not issue for it until it pays.
      status: 'locked',
      lockedReason: 'trial_ended',
      billedBy: 'billingsoft',
      users: { used: 0, limit: 3 },
      transactions: { used: 0, included: 1000, extra: 0, overageUnitPrice: 2.4 },
    });
  });

  it('answers 404 for an unknown Organization, and nothing to anyone but an operator', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const token = await loginOperator();

    expect(
      (await asOperator(token).get('/organizations/0123456789abcdef01234567/subscription')).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/platform/organizations/${String(org)}/subscription`)
          .set(adminHeaders)
      ).status,
    ).toBe(401);
  });
});

describe('GET /api/platform/organizations/:id/certification', () => {
  it('reports an Organization that has not started as the Organization’s own wizard would', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const token = await loginOperator();

    const res = await asOperator(token).get(`/organizations/${String(org)}/certification`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(certificationStateSchema.parse(res.body)).toMatchObject({
      started: false,
      environment: 'testecf',
      certificateReady: false,
      automation: { phase: 'needs_password' },
    });
  });

  it('reports the way, the stage and the test documents of one started Organization, and only its own', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const other = await createOrganization('101000002', 'Segunda');
    await Organization.updateOne({ _id: org }, { ambiente: 'certecf' });
    await runWithTenant(org, async () => {
      await Certification.create({
        _id: org,
        startedAt: new Date(),
        mode: 'automated',
        portalPassword: 'sealed',
        automation: { phase: 'waiting', portalStep: 2, activity: 'sending_test_set' },
      });
      await SetDocument.create({
        set: 'data',
        key: 'E310000000001',
        kind: 'ecf',
        type: '31',
        fileName: 'a.xml',
        xml: '<ECF/>',
        status: 'accepted',
      });
    });
    await runWithTenant(other, () =>
      Certification.create({ _id: other, startedAt: new Date(), mode: 'guided' }),
    );
    const token = await loginOperator();

    const res = await asOperator(token).get(`/organizations/${String(org)}/certification`);

    const state = certificationStateSchema.parse(res.body);
    expect(state).toMatchObject({
      started: true,
      environment: 'certecf',
      mode: 'automated',
      automation: { phase: 'waiting', portalStep: 2 },
      dataSet: { documents: [{ key: 'E310000000001', status: 'accepted' }] },
    });
    expect(state.approvalSet).toBeUndefined();
  });

  it('answers 404 for an unknown Organization, and nothing to anyone but an operator', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const token = await loginOperator();

    expect(
      (await asOperator(token).get('/organizations/0123456789abcdef01234567/certification')).status,
    ).toBe(404);
    expect((await asOperator(token).get('/organizations/no-es-un-id/certification')).status).toBe(
      404,
    );
    expect(
      (
        await request(app)
          .get(`/api/platform/organizations/${String(org)}/certification`)
          .set(adminHeaders)
      ).status,
    ).toBe(401);
  });
});

describe('GET /api/platform/organizations/:id/statement', () => {
  it('reports what a partner owes BillingSoft this month, for the operator who bills it', async () => {
    const partner = await createOrganization('101000001', 'Socio');
    await Organization.updateOne({ _id: partner }, { plan: 'partner' });
    await Organization.create({
      razonSocial: 'Cliente',
      rnc: '131000009',
      plan: 'pro',
      partnerId: partner,
      externalRef: 'tenant-1',
    });
    const token = await loginOperator();

    const res = await asOperator(token).get(`/organizations/${String(partner)}/statement`);

    expect(res.status).toBe(200);
    expect(partnerStatementResponseSchema.parse(res.body).statement).toMatchObject({
      platform: { plan: 'partner', charge: { total: 1500 } },
      customers: [{ plan: 'pro', charge: { price: 800, total: 560 } }],
      totals: { monthly: 2060 },
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers 409 for an Organization that is not a partner, 404 for an unknown one, and 401 to anyone but an operator', async () => {
    const org = await createOrganization('101000001', 'Primera');
    const token = await loginOperator();

    expect((await asOperator(token).get(`/organizations/${String(org)}/statement`)).status).toBe(
      409,
    );
    expect(
      (await asOperator(token).get('/organizations/0123456789abcdef01234567/statement')).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/platform/organizations/${String(org)}/statement`)
          .set(adminHeaders)
      ).status,
    ).toBe(401);
  });
});

describe('PATCH /api/platform/organizations/:id', () => {
  let org: Types.ObjectId;
  let token: string;

  beforeEach(async () => {
    org = await createOrganization('101000001', 'Primera');
    token = await loginOperator();
  });

  it('changes the editable fields and records exactly what changed', async () => {
    const res = await asOperator(token).patch(`/organizations/${String(org)}`, {
      razonSocial: 'Primera SRL',
      plan: 'custom',
      address: 'Av. 27 de Febrero 10, Santiago',
      ambiente: 'certecf',
    });

    expect(res.status).toBe(200);
    expect(platformOrganizationResponseSchema.parse(res.body).organization).toMatchObject({
      razonSocial: 'Primera SRL',
      address: 'Av. 27 de Febrero 10, Santiago',
      ambiente: 'certecf',
    });
    const event = await PlatformAuditEvent.findOne({ action: 'organization.update' });
    expect(event!.details).toEqual({
      razonSocial: { from: 'Primera', to: 'Primera SRL' },
      address: {
        from: 'Av. Winston Churchill 1099, Santo Domingo',
        to: 'Av. 27 de Febrero 10, Santiago',
      },
      ambiente: { from: 'testecf', to: 'certecf' },
    });
  });

  it('makes an Organization a partner by giving it the partner plan, and takes it back', async () => {
    const patch = (plan: string) =>
      asOperator(token).patch(`/organizations/${String(org)}`, { plan });
    const before = (await Organization.findById(org))!.plan;

    const made = await patch('partner');
    expect(platformOrganizationResponseSchema.parse(made.body).organization.plan).toBe('partner');
    await patch('essential');

    expect((await Organization.findById(org))!.plan).toBe('essential');
    const events = await PlatformAuditEvent.find({ action: 'organization.update' }).sort({
      _id: 1,
    });
    expect(events.map((event) => event.details as unknown)).toEqual([
      { plan: { from: before, to: 'partner' } },
      { plan: { from: 'partner', to: 'essential' } },
    ]);
  });

  it('never makes a partner pay by the year, whether it becomes one or is one already', async () => {
    await Organization.updateOne({ _id: org }, { billingInterval: 'annual' });

    const becomes = await asOperator(token).patch(`/organizations/${String(org)}`, {
      plan: 'partner',
    });
    await Organization.updateOne({ _id: org }, { plan: 'partner', billingInterval: 'monthly' });
    const switches = await asOperator(token).patch(`/organizations/${String(org)}`, {
      billingInterval: 'annual',
    });
    const monthly = await asOperator(token).patch(`/organizations/${String(org)}`, {
      plan: 'partner',
      billingInterval: 'monthly',
    });

    expect([becomes.status, switches.status, monthly.status]).toEqual([409, 409, 200]);
    expect(errorOf(becomes).fields).toHaveProperty('billingInterval');
    expect((await Organization.findById(org))!.billingInterval).toBe('monthly');
  });

  it('refuses the partner plan to a partner’s customer, which cannot be a partner', async () => {
    const partner = await createOrganization('101000002', 'Socio');
    await Organization.updateOne({ _id: partner }, { plan: 'partner' });
    const customer = await Organization.create({
      razonSocial: 'Cliente',
      rnc: '131000009',
      plan: 'pro',
      partnerId: partner,
      externalRef: 'tenant-1',
    });

    const res = await asOperator(token).patch(`/organizations/${String(customer._id)}`, {
      plan: 'partner',
    });

    expect(res.status).toBe(409);
    expect(errorOf(res).fields).toHaveProperty('plan');
    expect((await Organization.findById(customer._id))!.plan).toBe('pro');
  });

  it('tells the Organization’s webhook once DGII has certified it, and only then', async () => {
    await runWithTenant(org, () =>
      WebhookEndpoint.create({ url: 'https://8.8.8.8/hook', secret: 'sealed' }),
    );
    const queued = () =>
      runWithTenant(org, () =>
        WebhookDeliveryRecord.find({ type: 'organization.certified' }).lean(),
      );
    const patch = (ambiente: string) =>
      asOperator(token).patch(`/organizations/${String(org)}`, { ambiente });

    await patch('certecf');
    expect(await queued()).toEqual([]);

    await patch('ecf');
    await patch('ecf');

    const events = await queued();
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.body)).toMatchObject({
      type: 'organization.certified',
      organizationId: String(org),
      data: { environment: 'ecf' },
    });
  });

  it('assigns a plan and billing interval, recording both', async () => {
    const res = await asOperator(token).patch(`/organizations/${String(org)}`, {
      plan: 'max',
      billingInterval: 'annual',
    });

    expect(platformOrganizationResponseSchema.parse(res.body).organization).toMatchObject({
      plan: 'max',
      billingInterval: 'annual',
    });
    const event = await PlatformAuditEvent.findOne({ action: 'organization.update' });
    expect(event!.details).toEqual({
      plan: { from: 'custom', to: 'max' },
      billingInterval: { from: 'monthly', to: 'annual' },
    });
  });

  it('refuses a plan that is not in the catalog', async () => {
    const res = await asOperator(token).patch(`/organizations/${String(org)}`, {
      plan: 'standard',
    });

    expect(res.status).toBe(400);
    expect((await Organization.findById(org))!.plan).toBe('custom');
  });

  it('ends a trial when told the Organization has subscribed, and records it', async () => {
    const endsAt = new Date('2026-10-21T00:00:00Z');
    await Organization.updateOne({ _id: org }, { trialEndsAt: endsAt });

    const res = await asOperator(token).patch(`/organizations/${String(org)}`, {
      trialEndsAt: null,
    });

    const { organization } = platformOrganizationResponseSchema.parse(res.body);
    expect(organization.trialEndsAt).toBeUndefined();
    expect((await Organization.findById(org))!.trialEndsAt).toBeUndefined();
    const event = await PlatformAuditEvent.findOne({ action: 'organization.update' });
    expect(event!.details).toEqual({ trialEndsAt: { from: endsAt, to: null } });
  });

  it('extends a trial', async () => {
    const res = await asOperator(token).patch(`/organizations/${String(org)}`, {
      trialEndsAt: '2026-12-01T04:00:00.000Z',
    });

    expect(platformOrganizationResponseSchema.parse(res.body).organization.trialEndsAt).toBe(
      '2026-12-01T04:00:00.000Z',
    );
  });

  it('records nothing when an Organization with no trial is told to have none', async () => {
    await asOperator(token).patch(`/organizations/${String(org)}`, { trialEndsAt: null });

    expect(await PlatformAuditEvent.countDocuments({ action: 'organization.update' })).toBe(0);
  });

  it('records nothing when nothing changes', async () => {
    await asOperator(token).patch(`/organizations/${String(org)}`, { plan: 'custom' });

    expect(await PlatformAuditEvent.countDocuments({ action: 'organization.update' })).toBe(0);
  });

  describe('discount', () => {
    const patch = (body: Record<string, unknown>) =>
      asOperator(token).patch(`/organizations/${String(org)}`, body);
    const updates = () => PlatformAuditEvent.find({ action: 'organization.update' });

    beforeEach(async () => {
      await Organization.updateOne({ _id: org }, { plan: 'pro' });
    });

    it.each([
      { kind: 'percent', value: 20 },
      { kind: 'amount', value: 100 },
    ] as const)('grants %o, shows it and records who granted what', async (discount) => {
      const res = await patch({ discount });

      expect(res.status).toBe(200);
      expect(platformOrganizationResponseSchema.parse(res.body).organization.discount).toEqual(
        discount,
      );
      expect((await Organization.findById(org))!.discount).toMatchObject(discount);
      const [event] = await updates();
      expect(event!.actorId).toEqual(operatorId);
      expect(event!.details).toEqual({ discount: { from: null, to: discount } });
    });

    it('is the price the Organization then sees, for the operator who bills it', async () => {
      await patch({ discount: { kind: 'percent', value: 20 } });

      const res = await asOperator(token).get(`/organizations/${String(org)}/subscription`);

      expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
        discount: { kind: 'percent', value: 20 },
        charge: { price: 800, discountAmount: 160, total: 640 },
      });
    });

    it('replaces the discount it had, recording both', async () => {
      await patch({ discount: { kind: 'percent', value: 20 } });
      await patch({ discount: { kind: 'amount', value: 50 } });

      expect((await Organization.findById(org))!.discount).toMatchObject({
        kind: 'amount',
        value: 50,
      });
      expect((await updates()).at(-1)!.details).toEqual({
        discount: {
          from: { kind: 'percent', value: 20 },
          to: { kind: 'amount', value: 50 },
        },
      });
    });

    it('takes it away with null, recording it', async () => {
      await patch({ discount: { kind: 'percent', value: 20 } });

      const res = await patch({ discount: null });

      expect(
        platformOrganizationResponseSchema.parse(res.body).organization.discount,
      ).toBeUndefined();
      expect((await Organization.findById(org))!.discount).toBeUndefined();
      expect((await updates()).at(-1)!.details).toEqual({
        discount: { from: { kind: 'percent', value: 20 }, to: null },
      });
    });

    it('records nothing when the discount is already what it is told to be', async () => {
      await patch({ discount: null });
      expect(await updates()).toHaveLength(0);

      await patch({ discount: { kind: 'percent', value: 20 } });
      await patch({ discount: { kind: 'percent', value: 20 } });
      expect(await updates()).toHaveLength(1);
    });

    it('is recorded with the other changes of the same update', async () => {
      await patch({ billingInterval: 'annual', discount: { kind: 'percent', value: 5 } });

      expect((await updates())[0]!.details).toEqual({
        billingInterval: { from: 'monthly', to: 'annual' },
        discount: { from: null, to: { kind: 'percent', value: 5 } },
      });
    });

    it.each([
      { kind: 'percent', value: 0 },
      { kind: 'percent', value: 120 },
      { kind: 'amount', value: -5 },
      { kind: 'amount', value: 'much' },
      { kind: 'rebate', value: 5 },
    ])('refuses %o', async (discount) => {
      const res = await patch({ discount });

      expect(res.status).toBe(400);
      expect((await Organization.findById(org))!.discount).toBeUndefined();
    });

    it('refuses an amount above one charge of the plan, and grants nothing', async () => {
      const res = await patch({ discount: { kind: 'amount', value: 801 } });

      expect(res.status).toBe(400);
      expect(errorOf(res).fields).toHaveProperty('discount');
      expect((await Organization.findById(org))!.discount).toBeUndefined();
      expect(await updates()).toHaveLength(0);
    });

    it('measures that amount against the billing interval of the same update', async () => {
      const res = await patch({
        billingInterval: 'annual',
        discount: { kind: 'amount', value: 801 },
      });

      expect(res.status).toBe(200);
    });

    it('applies to the partner plan’s platform fee, which an operator may waive', async () => {
      await Organization.updateOne({ _id: org }, { plan: 'partner' });

      const granted = await patch({ discount: { kind: 'percent', value: 100 } });
      const res = await asOperator(token).get(`/organizations/${String(org)}/subscription`);

      expect(granted.status).toBe(200);
      expect(subscriptionResponseSchema.parse(res.body).subscription.charge).toEqual({
        price: 1500,
        discountAmount: 1500,
        total: 0,
      });
    });

    it('refuses a custom plan, which has no published price to discount', async () => {
      await Organization.updateOne({ _id: org }, { plan: 'custom' });

      const res = await patch({ discount: { kind: 'percent', value: 10 } });

      expect(res.status).toBe(409);
      expect(errorOf(res).fields).toHaveProperty('discount');
      expect((await Organization.findById(org))!.discount).toBeUndefined();
    });

    it('refuses to move a discounted Organization to a custom plan, until the discount is removed', async () => {
      await patch({ discount: { kind: 'percent', value: 10 } });

      const refused = await patch({ plan: 'custom' });
      expect(refused.status).toBe(409);
      expect((await Organization.findById(org))!.plan).toBe('pro');

      const both = await patch({ plan: 'custom', discount: null });
      expect(both.status).toBe(200);
    });

    it('refuses a partner’s customer, who already has the partner’s wholesale price', async () => {
      const partner = await createOrganization('101000002', 'Socio');
      await Organization.updateOne({ _id: partner }, { plan: 'partner' });
      const customer = await Organization.create({
        razonSocial: 'Cliente',
        rnc: '131000009',
        plan: 'pro',
        partnerId: partner,
        externalRef: 'tenant-1',
      });

      const res = await asOperator(token).patch(`/organizations/${String(customer._id)}`, {
        discount: { kind: 'percent', value: 10 },
      });

      expect(res.status).toBe(409);
      expect((await Organization.findById(customer._id))!.discount).toBeUndefined();
    });
  });

  describe('the RNC', () => {
    const CEDULA = '00112345678';
    const COMPANY_RNC = '131000002';
    const patch = (body: Record<string, unknown>) =>
      asOperator(token).patch(`/organizations/${String(org)}`, body);
    const inTenant = <T>(fn: () => Promise<T>) => runWithTenant(org, fn);
    const updates = () => PlatformAuditEvent.find({ action: 'organization.update' });
    const rncOf = async () => (await Organization.findById(org))!.rnc;
    const activeCertificates = () =>
      inTenant(() => Certificate.countDocuments({ status: 'active' }));

    const addCertificate = () =>
      inTenant(() =>
        Certificate.create({
          certificateDer: Buffer.from('der'),
          subject: `CN=${CEDULA}`,
          issuer: 'CN=Autoridad',
          serialNumber: '01',
          thumbprintSha256: 'a'.repeat(64),
          validFrom: new Date('2026-01-01'),
          validTo: new Date('2028-01-01'),
          privateKey: {
            masterKeyId: 'key-1',
            wrappedDataKey: Buffer.from('wrapped'),
            iv: Buffer.from('iv'),
            tag: Buffer.from('tag'),
            ciphertext: Buffer.from('secret'),
          },
          uploadedBy: 'user:test',
        }),
      );
    const startCertification = () =>
      inTenant(async () => {
        await Certification.create({ _id: org, startedAt: new Date(), mode: 'automated' });
        await SetDocument.create({
          set: 'data',
          key: 'E310000000001',
          kind: 'ecf',
          type: '31',
          fileName: 'a.xml',
          xml: '<a/>',
        });
      });
    const addSequence = (environment: 'testecf' | 'certecf' | 'ecf') =>
      inTenant(() =>
        Sequence.create({ documentType: '32', environment, rangeStart: 1, rangeEnd: 10, next: 1 }),
      );
    const addDocument = (environment: 'testecf' | 'ecf') =>
      inTenant(async () => {
        const sequence = await Sequence.create({
          documentType: '32',
          environment,
          rangeStart: 1,
          rangeEnd: 10,
          next: 2,
        });
        await EcfDocument.create({
          documentType: '32',
          environment,
          encf: 'E320000000001',
          sequenceId: sequence._id,
          issuedOn: '2026-10-22',
          total: new Types.Decimal128('2950.00'),
          securityCode: 'Ab3x+Z',
          fileName: `${CEDULA}E320000000001.xml`,
          xml: '<ECF/>',
          statusChangedAt: new Date(),
          retainUntil: retainUntil('2026-10-22'),
          issuedBy: 'user:test',
        });
      });
    const receiveDocument = (environment: 'certecf' | 'ecf') =>
      inTenant(() =>
        ReceivedDocument.create({
          documentType: '31',
          encf: 'E310000000001',
          issuerRnc: '101000009',
          issuerName: 'Proveedor SRL',
          issuedOn: '2026-10-22',
          total: new Types.Decimal128('2950.00'),
          securityCode: 'Ab3x+Z',
          fileName: '101000009E310000000001.xml',
          xml: '<ECF/>',
          acknowledgmentXml: '<ARECF/>',
          receivedAt: new Date(),
          environment,
          retainUntil: retainUntil('2026-10-22'),
        }),
      );

    beforeEach(async () => {
      // A partner who registered with his cédula, still in tests.
      await Organization.updateOne({ _id: org }, { rnc: CEDULA }, { overwriteImmutable: true });
    });

    it('changes from a cédula to a company RNC, and records what it was', async () => {
      const res = await patch({ rnc: COMPANY_RNC });

      expect(res.status).toBe(200);
      expect(platformOrganizationResponseSchema.parse(res.body).organization.rnc).toBe(COMPANY_RNC);
      expect(await rncOf()).toBe(COMPANY_RNC);
      const [event] = await updates();
      expect(event!.actorId).toEqual(operatorId);
      expect(event!.details).toEqual({ rnc: { from: CEDULA, to: COMPANY_RNC } });
    });

    it('is not an update when the RNC is the one it has', async () => {
      await startCertification();

      const res = await patch({ rnc: CEDULA });

      expect(res.status).toBe(200);
      expect(await updates()).toHaveLength(0);
      expect(await inTenant(() => Certification.exists({}))).not.toBeNull();
    });

    it('resets what was tied to the old taxpayer, and the Organization is back to testecf', async () => {
      await Organization.updateOne({ _id: org }, { ambiente: 'certecf' });
      await addCertificate();
      await startCertification();

      const res = await patch({ rnc: COMPANY_RNC });

      expect(res.status).toBe(200);
      expect(platformOrganizationResponseSchema.parse(res.body).organization.ambiente).toBe(
        'testecf',
      );
      expect(await activeCertificates()).toBe(0);
      const [retired] = await inTenant(() => Certificate.find().select('+privateKey'));
      expect(retired).toMatchObject({ status: 'superseded' });
      expect(retired!.supersededAt).toBeInstanceOf(Date);
      expect(retired!.privateKey).toBeUndefined();
      expect(await inTenant(() => Certification.countDocuments())).toBe(0);
      expect(await inTenant(() => SetDocument.countDocuments())).toBe(0);
      expect((await updates())[0]!.details).toEqual({
        rnc: { from: CEDULA, to: COMPANY_RNC },
        ambiente: { from: 'certecf', to: 'testecf' },
        reset: {
          from: { certificate: true, certification: true, testSetDocuments: 1 },
          to: null,
        },
      });
    });

    it('keeps the documents and sequences it made in tests, which are not fiscal records', async () => {
      await Organization.updateOne({ _id: org }, { ambiente: 'certecf' });
      await addDocument('testecf');
      await addSequence('certecf');
      await receiveDocument('certecf');

      const res = await patch({ rnc: COMPANY_RNC });

      expect(res.status).toBe(200);
      expect(await inTenant(() => EcfDocument.countDocuments())).toBe(1);
      expect(await inTenant(() => Sequence.countDocuments())).toBe(2);
      expect(await inTenant(() => ReceivedDocument.countDocuments())).toBe(1);
    });

    it('leaves the certificate and certification of another Organization alone', async () => {
      const other = await createOrganization('101000005');
      await runWithTenant(other, () =>
        Certification.create({ _id: other, startedAt: new Date(), mode: 'guided' }),
      );

      await patch({ rnc: COMPANY_RNC });

      expect(await runWithTenant(other, () => Certification.countDocuments())).toBe(1);
    });

    it('is refused in production, and nothing is reset', async () => {
      await Organization.updateOne({ _id: org }, { ambiente: 'ecf' });
      await addCertificate();
      await startCertification();

      const res = await patch({ rnc: COMPANY_RNC });

      expect(res.status).toBe(409);
      expect(errorOf(res).fields).toHaveProperty('rnc');
      expect(await rncOf()).toBe(CEDULA);
      expect(await activeCertificates()).toBe(1);
      expect(await inTenant(() => Certification.countDocuments())).toBe(1);
      expect(await updates()).toHaveLength(0);
    });

    it.each([
      ['a document', () => addDocument('ecf')],
      ['a sequence', () => addSequence('ecf')],
      ['a received document', () => receiveDocument('ecf')],
    ])(
      'is refused once it has %s of production, even if it was moved out of production',
      async (_, addProductionData) => {
        await addProductionData();
        await Organization.updateOne({ _id: org }, { ambiente: 'certecf' });
        await addCertificate();

        const res = await patch({ rnc: COMPANY_RNC });

        expect(res.status).toBe(409);
        expect(await rncOf()).toBe(CEDULA);
        expect(await activeCertificates()).toBe(1);
        expect((await Organization.findById(org))!.ambiente).toBe('certecf');
      },
    );

    it('refuses the RNC of another Organization, and undoes the reset', async () => {
      await createOrganization(COMPANY_RNC);
      await addCertificate();
      await startCertification();

      const res = await patch({ rnc: COMPANY_RNC });

      expect(res.status).toBe(409);
      expect(errorOf(res).fields).toHaveProperty('rnc');
      expect(await rncOf()).toBe(CEDULA);
      expect(await activeCertificates()).toBe(1);
      expect(await inTenant(() => Certification.countDocuments())).toBe(1);
      expect(await inTenant(() => SetDocument.countDocuments())).toBe(1);
      expect(await updates()).toHaveLength(0);
    });

    it.each([['12345'], ['13100000A'], ['']])('refuses %j', async (rnc) => {
      const res = await patch({ rnc });

      expect(res.status).toBe(400);
      expect(await rncOf()).toBe(CEDULA);
    });

    it('refuses to be sent with an ambiente: changing it returns the Organization to testecf', async () => {
      const res = await patch({ rnc: COMPANY_RNC, ambiente: 'ecf' });

      expect(res.status).toBe(400);
      expect(await rncOf()).toBe(CEDULA);
    });

    it('changes along with the other fields of the same update', async () => {
      const res = await patch({ rnc: COMPANY_RNC, razonSocial: 'Empresa SRL' });

      expect(res.status).toBe(200);
      expect((await updates())[0]!.details).toEqual({
        rnc: { from: CEDULA, to: COMPANY_RNC },
        razonSocial: { from: 'Primera', to: 'Empresa SRL' },
      });
    });
  });

  it('answers 404 for an unknown Organization', async () => {
    const res = await asOperator(token).patch('/organizations/0123456789abcdef01234567', {
      plan: 'pro',
    });
    expect(res.status).toBe(404);
  });
});

describe('deleting an Organization', () => {
  it('is only ever a deactivation: its data stays, its users lose access', async () => {
    const org = await createOrganization('101000001');
    const userId = await createUser('ana@example.com');
    await addMembership(userId, org, await createRole(org, 'admin', ['billing.access']));
    const userToken = await loginToDashboard(app, 'ana@example.com');
    const token = await loginOperator();

    expect((await asOperator(token).delete(`/organizations/${String(org)}`)).status).toBe(404);
    expect(await Organization.exists({ _id: org, isActive: true })).not.toBeNull();

    const res = await asOperator(token).patch(`/organizations/${String(org)}`, { isActive: false });

    expect(platformOrganizationResponseSchema.parse(res.body).organization.isActive).toBe(false);
    expect(await Organization.exists({ _id: org })).not.toBeNull();
    expect(await OrganizationMembership.countDocuments({ organizationId: org })).toBe(1);
    const me = meResponseSchema.parse(
      (
        await request(app)
          .get('/api/me')
          .set(browserHeaders)
          .set('Cookie', sessionCookie(userToken))
      ).body,
    );
    expect(me.activeOrganization).toBeNull();
    expect(
      (
        await request(app)
          .get('/api/permissions')
          .set(browserHeaders)
          .set('Cookie', sessionCookie(userToken))
      ).status,
    ).toBe(403);
    expect(await Session.countDocuments({ userId })).toBe(1);
  });
});
