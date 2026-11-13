import {
  apiConfigTestResponseSchema,
  apiDocumentResponseSchema,
  createPartnerOrganizationResponseSchema,
  createdApiKeyResponseSchema,
  type CreatePartnerOrganizationRequest,
  documentListResponseSchema,
  ORGANIZATION_HEADER,
  partnerOrganizationListResponseSchema,
  partnerOrganizationResponseSchema,
  planCatalog,
  plansResponseSchema,
  subscriptionResponseSchema,
  webhookSecretResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import type { DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { pino } from 'pino';
import { EXAMPLES } from '../api/operations';
import { AuditEvent } from '../audit/auditEvent.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { setPlanPrice } from '../billing/planPrices';
import { Organization } from '../organizations/organization.model';
import { User } from '../users/user.model';
import { WebhookEndpoint } from '../webhooks/webhook.model';
import { PARTNER_PAGE_SIZE } from './partners.service';

useTestDatabase();

/** Links `customer` to `partner`, as provisioning does (the field is immutable to ordinary updates). */
const linkToPartner = (customer: Types.ObjectId, partner: Types.ObjectId, externalRef: string) =>
  Organization.updateOne(
    { _id: customer },
    { partnerId: partner, externalRef },
    { overwriteImmutable: true },
  );

const platform = { reason: 'test', actor: 'test', logger: pino({ level: 'silent' }) };
const inPlatform = <T>(fn: () => Promise<T>) => runAsPlatform(platform, fn);

/** A customer to provision: an RNC no billing Organization of these tests has. */
const NEW_CUSTOMER: CreatePartnerOrganizationRequest = {
  ...EXAMPLES.customer,
  rnc: '131000050',
  admin: { ...EXAMPLES.customer.admin },
};

let context: BillingTestApp;
let app: Express;
let partnerId: Types.ObjectId;
let partnerKey: string;
let partnerKeyId: string;
let partnerAdmin: DashboardUser;

/** A key for `organization`'s admin, as its integrator would hold. */
async function keyFor(admin: Awaited<ReturnType<typeof billingOrganization>>['admin']) {
  const res = await admin.post('/api-keys', { name: 'Pilloto' });
  expect(res.status).toBe(201);
  return createdApiKeyResponseSchema.parse(res.body);
}

const api = (token: string, customerId?: string | Types.ObjectId) => {
  const withHeaders = (req: request.Test, idempotencyKey?: string) => {
    req.set('Authorization', `Bearer ${token}`);
    if (customerId) req.set(ORGANIZATION_HEADER, String(customerId));
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    return req;
  };
  return {
    get: (path: string) => withHeaders(request(app).get(`/v1${path}`)),
    post: (path: string, body: object = {}, idempotencyKey?: string) =>
      withHeaders(request(app).post(`/v1${path}`), idempotencyKey).send(body),
    put: (path: string, body: object) => withHeaders(request(app).put(`/v1${path}`)).send(body),
    patch: (path: string, body: object) => withHeaders(request(app).patch(`/v1${path}`)).send(body),
  };
};

beforeEach(async () => {
  context = billingTestApp();
  ({ app } = context);
  const partner = await billingOrganization(context, '131000001');
  partnerId = partner.organizationId;
  partnerAdmin = partner.admin;
  await Organization.updateOne({ _id: partnerId }, { plan: 'partner' });
  const issued = await keyFor(partner.admin);
  partnerKey = issued.key;
  partnerKeyId = issued.apiKey.id;
});

/** The customer Organization a partner key provisioned through the API. */
async function provision(
  overrides: Partial<CreatePartnerOrganizationRequest> = {},
  key = partnerKey,
) {
  const res = await api(key).post('/partner/organizations', { ...NEW_CUSTOMER, ...overrides });
  return res;
}

describe('POST /v1/partner/organizations', () => {
  it('provisions the customer for the partner, with an invited first administrator', async () => {
    const res = await provision();

    expect(res.status).toBe(201);
    const { organization, admin } = createPartnerOrganizationResponseSchema.parse(res.body);
    expect(organization).toMatchObject({
      externalRef: 'tenant_8f2c1a',
      rnc: NEW_CUSTOMER.rnc,
      razonSocial: NEW_CUSTOMER.razonSocial,
      environment: 'testecf',
      certification: 'not_started',
      isActive: true,
    });
    expect(admin).toEqual({ email: 'carla@hotel.example', invited: true });

    const stored = await Organization.findById(organization.id);
    expect(stored).toMatchObject({ plan: 'essential', onboardingStatus: 'pending' });
    expect(String(stored!.partnerId)).toBe(String(partnerId));
    const memberships = await inPlatform(() =>
      OrganizationMembership.find({ organizationId: organization.id }).lean(),
    );
    expect(memberships).toHaveLength(1);
    // Not the owner: ownership bypasses every permission, and the customer certifies, nothing more.
    expect(memberships[0]).toMatchObject({ isOrgOwner: false });
    // They sign in to BillingSoft to certify, so they are emailed a link to choose a password.
    expect(context.outbox.messages.map((m) => m.to)).toContain('carla@hotel.example');
    expect(context.outbox.latestTokenFor('carla@hotel.example')).toBeTruthy();
  });

  it('audits it in the partner’s own trail, attributed to the key', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision()).body,
    );

    const events = await runWithTenant(partnerId, () =>
      AuditEvent.find({ action: 'partner.organization_created' }).lean(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: `apiClient:${partnerKeyId}`,
      details: { id: organization.id, externalRef: 'tenant_8f2c1a', rnc: NEW_CUSTOMER.rnc },
    });
  });

  it('gives an existing user the membership without a new invitation', async () => {
    const { email } = (await User.findById(partnerAdmin.userId))!;
    context.outbox.messages.length = 0;

    const res = await provision({ admin: { name: 'Cualquiera', email } });

    expect(createPartnerOrganizationResponseSchema.parse(res.body).admin).toEqual({
      email,
      invited: false,
    });
    expect(context.outbox.messages).toEqual([]);
    const memberships = await inPlatform(() =>
      OrganizationMembership.countDocuments({ userId: partnerAdmin.userId }),
    );
    expect(memberships).toBe(2);
  });

  it('refuses an RNC or an identifier that already exists', async () => {
    expect((await provision()).status).toBe(201);

    const sameRnc = await provision({ externalRef: 'other' });
    const sameRef = await provision({ rnc: '131000009' });

    expect(sameRnc.status).toBe(409);
    expect(sameRnc.body).toMatchObject({
      error: { fields: { rnc: expect.any(String) as string } },
    });
    expect(sameRef.status).toBe(409);
    expect(sameRef.body).toMatchObject({
      error: { fields: { externalRef: expect.any(String) as string } },
    });
  });

  it('lets two partners use the same identifier for different customers', async () => {
    const other = await billingOrganization(context, '131000002');
    await Organization.updateOne({ _id: other.organizationId }, { plan: 'partner' });
    const otherKey = (await keyFor(other.admin)).key;

    expect((await provision()).status).toBe(201);
    expect((await provision({ rnc: '131000009' }, otherKey)).status).toBe(201);
  });

  it('validates the customer’s data', async () => {
    const res = await provision({ rnc: '123', address: '' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { code: 'VALIDATION_ERROR', fields: { rnc: expect.any(String) as string } },
    });
  });

  it('is for partners only, and never for a request that names a customer', async () => {
    const plain = await billingOrganization(context, '131000003');
    const plainKey = (await keyFor(plain.admin)).key;

    expect((await provision({}, plainKey)).status).toBe(403);
    expect((await api(plainKey).get('/partner/organizations')).status).toBe(403);
    const customer = createPartnerOrganizationResponseSchema.parse((await provision()).body);
    const named = await api(partnerKey, customer.organization.id).get('/partner/organizations');
    expect(named.status).toBe(400);
  });
});

describe('the plan of a customer', () => {
  it.each([
    ['is required', { plan: undefined }],
    ['cannot be custom: that is quoted, not chosen', { plan: 'custom' }],
    ['must be in the catalog', { plan: 'standard' }],
  ])('%s', async (_case, change) => {
    const res = await provision(change as Partial<CreatePartnerOrganizationRequest>);

    expect(res.status).toBe(400);
    expect(await Organization.countDocuments({ partnerId })).toBe(0);
  });

  it('is the one the partner sends, and it sets the customer’s limits', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision({ plan: 'pro' })).body,
    );

    expect(organization.plan).toBe('pro');
    expect((await Organization.findById(organization.id))!.plan).toBe('pro');
    const subscription = subscriptionResponseSchema.parse(
      (await api(partnerKey, organization.id).get('/subscription')).body,
    ).subscription;
    expect(subscription).toMatchObject({
      plan: 'pro',
      billedBy: 'partner',
      status: 'active',
      users: { used: 1, limit: 3 },
      transactions: { used: 0, included: 1000 },
    });
  });

  it('can be changed later, and the change is recorded', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision()).body,
    );

    const res = await api(partnerKey).patch(`/partner/organizations/${organization.id}`, {
      plan: 'max',
    });

    expect(partnerOrganizationResponseSchema.parse(res.body).organization.plan).toBe('max');
    const [event] = await runWithTenant(partnerId, () =>
      AuditEvent.find({ action: 'partner.organization_updated' }).lean(),
    );
    expect(event!.details).toMatchObject({ plan: { from: 'essential', to: 'max' } });
    // `custom` is quoted and `partner` is assigned: a partner chooses neither for a customer.
    for (const plan of ['custom', 'partner']) {
      expect(
        (await api(partnerKey).patch(`/partner/organizations/${organization.id}`, { plan })).status,
        plan,
      ).toBe(400);
    }
  });

  it('is shown with the current prices to read, to a partner or to any key', async () => {
    const res = await api(partnerKey).get('/plans');

    expect(plansResponseSchema.parse(res.body)).toEqual(planCatalog());
  });

  it('follows the price list when an operator edits it', async () => {
    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', new Date());

    const pro = plansResponseSchema
      .parse((await api(partnerKey).get('/plans')).body)
      .plans.find((plan) => plan.id === 'pro')!;

    expect(pro.price.monthly).toBe(1000);
    expect(pro.partnerPrice.monthly).toBe(700);
  });
});

describe('the partner’s customers', () => {
  it('lists them newest first, pages them and finds one by its identifier', async () => {
    for (let n = 1; n <= PARTNER_PAGE_SIZE + 1; n++) {
      await Organization.create({
        razonSocial: `Cliente ${n}`,
        rnc: String(900000000 + n),
        plan: 'essential',
        partnerId,
        externalRef: `t${n}`,
        address: 'Calle 1',
      });
    }

    const first = partnerOrganizationListResponseSchema.parse(
      (await api(partnerKey).get('/partner/organizations')).body,
    );
    const second = partnerOrganizationListResponseSchema.parse(
      (await api(partnerKey).get('/partner/organizations?page=2')).body,
    );
    const found = partnerOrganizationListResponseSchema.parse(
      (await api(partnerKey).get('/partner/organizations?externalRef=t3')).body,
    );

    expect(first).toMatchObject({ total: PARTNER_PAGE_SIZE + 1, pageSize: PARTNER_PAGE_SIZE });
    expect(first.organizations).toHaveLength(PARTNER_PAGE_SIZE);
    expect(second.organizations).toHaveLength(1);
    expect(found.organizations.map((o) => o.externalRef)).toEqual(['t3']);
  });

  it('shows a partner only its own customers', async () => {
    const mine = createPartnerOrganizationResponseSchema.parse((await provision()).body);
    const other = await billingOrganization(context, '131000002');
    await Organization.updateOne({ _id: other.organizationId }, { plan: 'partner' });
    const otherKey = (await keyFor(other.admin)).key;

    const theirs = partnerOrganizationListResponseSchema.parse(
      (await api(otherKey).get('/partner/organizations')).body,
    );

    expect(theirs.organizations).toEqual([]);
    expect((await api(otherKey).get(`/partner/organizations/${mine.organization.id}`)).status).toBe(
      404,
    );
    expect(
      (
        await api(otherKey).patch(`/partner/organizations/${mine.organization.id}`, {
          address: 'x',
        })
      ).status,
    ).toBe(404);
    expect((await api(partnerKey).get('/partner/organizations/not-an-id')).status).toBe(404);
  });

  it('reports where its certification stands, following the DGII environment', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision()).body,
    );
    const certification = async () =>
      partnerOrganizationResponseSchema.parse(
        (await api(partnerKey).get(`/partner/organizations/${organization.id}`)).body,
      ).organization.certification;

    expect(await certification()).toBe('not_started');
    await Organization.updateOne({ _id: organization.id }, { ambiente: 'certecf' });
    expect(await certification()).toBe('in_progress');
    await Organization.updateOne({ _id: organization.id }, { ambiente: 'ecf' });
    expect(await certification()).toBe('certified');
  });

  it('updates the name and address and deactivates, recording what changed', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision()).body,
    );
    const path = `/partner/organizations/${organization.id}`;

    const changed = await api(partnerKey).patch(path, {
      ...EXAMPLES.customerUpdate,
      isActive: false,
    });

    expect(partnerOrganizationResponseSchema.parse(changed.body).organization).toMatchObject({
      address: EXAMPLES.customerUpdate.address,
      isActive: false,
    });
    const [event] = await runWithTenant(partnerId, () =>
      AuditEvent.find({ action: 'partner.organization_updated' }).lean(),
    );
    expect(event).toMatchObject({
      actor: `apiClient:${partnerKeyId}`,
      details: {
        id: organization.id,
        address: { from: NEW_CUSTOMER.address, to: EXAMPLES.customerUpdate.address },
        isActive: { from: true, to: false },
      },
    });
    // Nothing changed, nothing recorded.
    await api(partnerKey).patch(path, { isActive: false });
    expect(
      await runWithTenant(partnerId, () =>
        AuditEvent.countDocuments({ action: 'partner.organization_updated' }),
      ),
    ).toBe(1);
  });

  it('never changes the taxpayer or the DGII environment', async () => {
    const { organization } = createPartnerOrganizationResponseSchema.parse(
      (await provision()).body,
    );
    const path = `/partner/organizations/${organization.id}`;

    expect((await api(partnerKey).patch(path, { rnc: '131000009' })).status).toBe(400);
    expect((await api(partnerKey).patch(path, { ambiente: 'ecf' })).status).toBe(400);
    expect((await api(partnerKey).patch(path, {})).status).toBe(400);
  });
});

describe('acting for a customer', () => {
  let customerId: Types.ObjectId;

  beforeEach(async () => {
    // A customer that can already sign and number documents, linked to the partner.
    ({ organizationId: customerId } = await billingOrganization(context, '131000002'));
    await linkToPartner(customerId, partnerId, 'tenant-1');
  });

  it('issues a document for the customer, not for the partner', async () => {
    const res = await api(partnerKey, customerId).post('/invoices', EXAMPLES.invoices, 'order-1');

    expect(res.status).toBe(201);
    const { documentId } = apiDocumentResponseSchema.parse(res.body);
    const stored = await runWithTenant(customerId, () => EcfDocument.findById(documentId).lean());
    expect(stored).toMatchObject({ encf: 'E310000000001', issuedBy: `apiClient:${partnerKeyId}` });
    // Not in the partner's own books.
    expect(await runWithTenant(partnerId, () => EcfDocument.countDocuments())).toBe(0);
    const own = documentListResponseSchema.parse((await api(partnerKey).get('/documents')).body);
    const theirs = documentListResponseSchema.parse(
      (await api(partnerKey, customerId).get('/documents')).body,
    );
    expect(own.documents).toEqual([]);
    expect(theirs.documents.map((d) => d.id)).toEqual([documentId]);
  });

  it('reads the customer’s own account, sequences and webhook', async () => {
    const config = apiConfigTestResponseSchema.parse(
      (await api(partnerKey, customerId).get('/config/test')).body,
    );
    expect(config.organization.rnc).toBe('131000002');

    const register = await api(partnerKey, customerId).put('/webhook', {
      url: 'https://8.8.8.8/hook',
    });
    expect(webhookSecretResponseSchema.parse(register.body).secret).toBeTruthy();
    const endpoints = await inPlatform(() => WebhookEndpoint.find().lean());
    expect(endpoints.map((e) => String(e.organizationId))).toEqual([String(customerId)]);
    expect(
      await runWithTenant(customerId, () => AuditEvent.findOne({ action: 'webhook.set' }).lean()),
    ).toMatchObject({ actor: `apiClient:${partnerKeyId}` });
  });

  it('keeps the same Idempotency-Key apart per customer', async () => {
    const other = await billingOrganization(context, '131000003');
    await linkToPartner(other.organizationId, partnerId, 'tenant-2');

    const a = await api(partnerKey, customerId).post('/invoices', EXAMPLES.invoices, 'same-key');
    const b = await api(partnerKey, other.organizationId).post(
      '/invoices',
      EXAMPLES.invoices,
      'same-key',
    );

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.headers['idempotent-replayed']).toBeUndefined();
    expect(b.headers['idempotent-replayed']).toBeUndefined();
  });

  it('refuses a customer that is not the partner’s, as it does an unknown one', async () => {
    const stranger = await billingOrganization(context, '131000004');
    const strangerKey = (await keyFor(stranger.admin)).key;
    const unrelated = await billingOrganization(context, '131000005');

    const notMine = await api(partnerKey, unrelated.organizationId).get('/config/test');
    const unknown = await api(partnerKey, '65a000000000000000000000').get('/config/test');
    const malformed = await api(partnerKey, 'nonsense').get('/config/test');
    // A key that is not a partner's cannot name a customer, even its own Organization.
    const notAPartner = await api(strangerKey, stranger.organizationId).get('/config/test');

    expect([notMine.status, unknown.status, malformed.status, notAPartner.status]).toEqual([
      404, 404, 404, 404,
    ]);
    expect(notMine.body).toEqual(unknown.body);
  });

  it('stops when the partner is off the partner plan, or the customer is deactivated', async () => {
    expect((await api(partnerKey, customerId).get('/config/test')).status).toBe(200);

    await Organization.updateOne({ _id: customerId }, { isActive: false });
    expect((await api(partnerKey, customerId).get('/config/test')).status).toBe(403);

    await Organization.updateOne({ _id: customerId }, { isActive: true });
    await Organization.updateOne({ _id: partnerId }, { plan: 'custom' });
    expect((await api(partnerKey, customerId).get('/config/test')).status).toBe(404);
  });
});
