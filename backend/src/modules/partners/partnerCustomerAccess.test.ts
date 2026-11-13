import {
  createPartnerOrganizationResponseSchema,
  createdApiKeyResponseSchema,
  dashboardSchema,
  meResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders } from '../../../test/app';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { createUser } from '../../../test/fixtures';
import { loginToDashboard, sessionCookie } from '../../../test/session';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { pino } from 'pino';
import { EXAMPLES } from '../api/operations';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role } from '../roles/role.model';

useTestDatabase();

/**
 * What a partner's customer may do in BillingSoft (BILLINGSOFT_ARCHITECTURE.md §6.4): upload its
 * digital certificate and complete its DGII certification. The partner does the rest through the
 * API, so none of the rest is the customer's to read or change.
 */
const CERTIFICATION_PERMISSIONS = ['billing.certificates.manage', 'billing.certification.manage'];

const ADMIN_EMAIL = EXAMPLES.customer.admin.email;

let app: Express;
let customerId: Types.ObjectId;
let customer: ReturnType<typeof asUser>;

/** Requests to the dashboard's API as the user holding `cookie`. */
function asUser(cookie: string) {
  const as = (req: request.Test) => req.set(browserHeaders).set('Cookie', cookie);
  return {
    get: (path: string) => as(request(app).get(`/api${path}`)),
    post: (path: string, body: object = {}) => as(request(app).post(`/api${path}`)).send(body),
    put: (path: string, body: object = {}) => as(request(app).put(`/api${path}`)).send(body),
    patch: (path: string, body: object = {}) => as(request(app).patch(`/api${path}`)).send(body),
  };
}

beforeEach(async () => {
  const context = billingTestApp();
  ({ app } = context);
  const partner = await billingOrganization(context, '131000001');
  await Organization.updateOne({ _id: partner.organizationId }, { plan: 'partner' });
  const issued = createdApiKeyResponseSchema.parse(
    (await partner.admin.post('/api-keys', { name: 'Pilloto' })).body,
  );

  // The customer's administrator already has an account, so they can sign in at once.
  await createUser(ADMIN_EMAIL);
  const provisioned = await request(app)
    .post('/v1/partner/organizations')
    .set('Authorization', `Bearer ${issued.key}`)
    .send({ ...EXAMPLES.customer, rnc: '131000050' });
  expect(provisioned.status).toBe(201);
  customerId = new Types.ObjectId(
    createPartnerOrganizationResponseSchema.parse(provisioned.body).organization.id,
  );
  customer = asUser(sessionCookie(await loginToDashboard(app, ADMIN_EMAIL)));
});

const platform = { reason: 'test', actor: 'test', logger: pino({ level: 'silent' }) };

describe('a partner’s customer, provisioned through the partner API', () => {
  it('holds the certification role alone, and does not own the Organization', async () => {
    const roles = await runWithTenant(customerId, () => Role.find().lean());
    const memberships = await runAsPlatform(platform, () =>
      OrganizationMembership.find({ organizationId: customerId }).lean(),
    );

    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({
      name: 'certifier',
      isSystem: true,
      permissions: CERTIFICATION_PERMISSIONS,
    });
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ isOrgOwner: false, isActive: true });
    expect(String(memberships[0]!.roleId)).toBe(String(roles[0]!._id));
  });

  it('is told, in the session, that it may do exactly that', async () => {
    const res = await customer.get('/me');

    expect(res.status).toBe(200);
    expect(meResponseSchema.parse(res.body).activeOrganization).toMatchObject({
      role: { name: 'certifier', isSystem: true },
      isOrgOwner: false,
      permissions: CERTIFICATION_PERMISSIONS,
      apiAccess: false,
    });
  });

  it('has no API access of its own, even on a plan that includes the API: its partner acts for it', async () => {
    await Organization.updateOne({ _id: customerId }, { plan: 'max' });

    const me = meResponseSchema.parse((await customer.get('/me')).body);

    expect(me.activeOrganization!.apiAccess).toBe(false);
    expect((await customer.get('/api-keys')).status).toBe(403);
  });

  it('can manage its certificate and run its certification', async () => {
    expect((await customer.get('/certificates')).status).toBe(200);
    expect((await customer.get('/certification')).status).toBe(200);
    expect((await customer.post('/certification/start', { mode: 'guided' })).status).toBe(200);
  });

  it('still has a home to land on: its onboarding, and a summary of what it may see', async () => {
    expect((await customer.get('/onboarding')).status).toBe(200);

    const res = await customer.get('/dashboard');

    expect(res.status).toBe(200);
    const summary = dashboardSchema.parse(res.body);
    expect(summary.certificate).toEqual({ state: 'none' });
    // Nothing of what the partner issues or manages shows.
    expect(Object.keys(summary).sort()).toEqual(['certificate', 'dgii']);
  });

  it.each([
    ['read its documents', 'get', '/documents'],
    ['open a document', 'get', '/documents/65a000000000000000000000'],
    ['export its documents', 'get', '/documents/export'],
    ['listen to its documents', 'get', '/documents/events'],
    ['issue an invoice', 'post', '/invoices'],
    ['annul a document', 'post', '/documents/65a000000000000000000000/notes'],
    ['read its customers', 'get', '/customers'],
    ['create a customer', 'post', '/customers'],
    ['read its sequences', 'get', '/sequences'],
    ['record a sequence', 'post', '/sequences'],
    ['read the documents it received', 'get', '/received'],
    ['decide on a received document', 'post', '/received/65a000000000000000000000/decision'],
    ['read its contingencies', 'get', '/contingencies'],
    ['read its settings', 'get', '/organization'],
    ['change its settings', 'put', '/organization'],
    ['read its subscription', 'get', '/subscription'],
    ['change its plan', 'patch', '/subscription'],
    ['read its users', 'get', '/users'],
    ['invite a user', 'post', '/users'],
    ['read the permission catalog, to edit roles', 'get', '/permissions'],
    ['use API keys', 'get', '/api-keys'],
    ['create an API key', 'post', '/api-keys'],
    ['set a webhook', 'put', '/webhook'],
  ] as const)('cannot %s', async (_what, method, path) => {
    const res = method === 'get' ? await customer.get(path) : await customer[method](path, {});

    expect(res.status).toBe(403);
  });

  it('cannot widen what it may do by inviting someone, nor by being invited itself', async () => {
    const invite = await customer.post('/users', {
      name: 'Otro',
      email: 'otro@hotel.example',
      roleId: '65a000000000000000000000',
    });

    expect(invite.status).toBe(403);
    expect(
      await runAsPlatform(platform, () =>
        OrganizationMembership.countDocuments({ organizationId: customerId }),
      ),
    ).toBe(1);
  });
});
