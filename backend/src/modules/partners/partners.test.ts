import {
  apiConfigTestResponseSchema,
  apiDocumentResponseSchema,
  createdApiKeyResponseSchema,
  type CreatePartnerOrganizationRequest,
  documentListResponseSchema,
  ORGANIZATION_HEADER,
  partnerOrganizationListResponseSchema,
  partnerOrganizationResponseSchema,
  partnerStatementResponseSchema,
  planCatalog,
  plansResponseSchema,
  subscriptionResponseSchema,
  webhookSecretResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  billingOrganization,
  billingTestApp,
  setTestPrices,
  startPlanOn,
  type BillingTestApp,
} from '../../../test/billing';
import { operatorClient } from '../../../test/operator';
import { dashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { pino } from 'pino';
import { EXAMPLES } from '../api/operations';
import { AuditEvent } from '../audit/auditEvent.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { BillingCharge } from '../billing/billingCharge.model';
import { currentPrices, setPlanPrice } from '../billing/planPrices';
import { Organization } from '../organizations/organization.model';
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
};

let context: BillingTestApp;
let app: Express;
let partnerId: Types.ObjectId;
let partnerKey: string;
let partnerKeyId: string;
let partnerAdmin: Awaited<ReturnType<typeof billingOrganization>>['admin'];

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
    delete: (path: string) => withHeaders(request(app).delete(`/v1${path}`)),
  };
};

beforeEach(async () => {
  await setTestPrices();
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

describe('GET /api/partner/organizations: the partner’s Organizaciones page', () => {
  it('lists the Organizations the partner provisioned, as the API does, read-only', async () => {
    await provision({ rnc: '131000051', externalRef: 'tenant-a' });
    await provision({ rnc: '131000052', externalRef: 'tenant-b' });

    const res = await partnerAdmin.get('/partner/organizations');

    expect(res.status).toBe(200);
    const page = partnerOrganizationListResponseSchema.parse(res.body);
    expect(page.total).toBe(2);
    expect(page.organizations.map((organization) => organization.externalRef)).toEqual([
      'tenant-b',
      'tenant-a',
    ]);
    expect(page.organizations[0]).toMatchObject({
      certification: 'not_started',
      certificate: 'none',
      isActive: true,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    // Nothing to change from the page: no verb but GET.
    expect((await partnerAdmin.post('/partner/organizations', NEW_CUSTOMER)).status).toBe(404);
    expect(
      (await partnerAdmin.put(`/partner/organizations/${page.organizations[0]!.id}`, {})).status,
    ).toBe(404);
  });

  it('pages like the API, and never lists another partner’s Organizations', async () => {
    const other = await billingOrganization(context, '131000002');
    await Organization.updateOne({ _id: other.organizationId }, { plan: 'partner' });
    const otherKey = (await keyFor(other.admin)).key;
    await provision({ rnc: '131000051' }, otherKey);
    await provision({ rnc: '131000052' });

    const mine = partnerOrganizationListResponseSchema.parse(
      (await partnerAdmin.get('/partner/organizations')).body,
    );
    expect(mine.organizations.map((organization) => organization.rnc)).toEqual(['131000052']);
    expect(
      partnerOrganizationListResponseSchema.parse(
        (await partnerAdmin.get('/partner/organizations?page=2')).body,
      ).organizations,
    ).toEqual([]);
  });

  it('is for those who manage the partner’s subscription, and for partners only', async () => {
    const accountant = await dashboardUser(app, partnerId, ['billing.invoices.view']);
    const ordinary = await billingOrganization(context, '131000004');
    await Organization.updateOne({ _id: ordinary.organizationId }, { plan: 'pro' });

    expect((await accountant.get('/partner/organizations')).status).toBe(403);
    expect((await ordinary.admin.get('/partner/organizations')).status).toBe(403);
  });
});

describe('POST /v1/partner/organizations', () => {
  it('provisions the customer for the partner, with no users and no email', async () => {
    context.outbox.messages.length = 0;

    const res = await provision();

    expect(res.status).toBe(201);
    const { organization } = partnerOrganizationResponseSchema.parse(res.body);
    expect(organization).toMatchObject({
      externalRef: 'tenant_8f2c1a',
      rnc: NEW_CUSTOMER.rnc,
      razonSocial: NEW_CUSTOMER.razonSocial,
      environment: 'testecf',
      certification: 'not_started',
      certificate: 'none',
      process: { status: 'not_started' },
      isActive: true,
    });

    const stored = await Organization.findById(organization.id);
    expect(stored).toMatchObject({ plan: 'essential', onboardingStatus: 'pending' });
    expect(String(stored!.partnerId)).toBe(String(partnerId));
    // The customer never signs in to BillingSoft: nobody is added, and nobody is emailed.
    const memberships = await inPlatform(() =>
      OrganizationMembership.countDocuments({ organizationId: organization.id }),
    );
    expect(memberships).toBe(0);
    expect(context.outbox.messages).toEqual([]);
  });

  it('audits it in the partner’s own trail, attributed to the key', async () => {
    const { organization } = partnerOrganizationResponseSchema.parse((await provision()).body);

    const events = await runWithTenant(partnerId, () =>
      AuditEvent.find({ action: 'partner.organization_created' }).lean(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: `apiClient:${partnerKeyId}`,
      details: { id: organization.id, externalRef: 'tenant_8f2c1a', rnc: NEW_CUSTOMER.rnc },
    });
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
    const customer = partnerOrganizationResponseSchema.parse((await provision()).body);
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
    const { organization } = partnerOrganizationResponseSchema.parse(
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
      users: { used: 0, limit: 3 },
      transactions: { used: 0, included: 1000 },
    });
  });

  it('can be changed later, and the change is recorded', async () => {
    const { organization } = partnerOrganizationResponseSchema.parse((await provision()).body);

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

    expect(plansResponseSchema.parse(res.body)).toEqual(planCatalog(await currentPrices()));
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
    const mine = partnerOrganizationResponseSchema.parse((await provision()).body);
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
    const { organization } = partnerOrganizationResponseSchema.parse((await provision()).body);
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
    const { organization } = partnerOrganizationResponseSchema.parse((await provision()).body);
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
    const { organization } = partnerOrganizationResponseSchema.parse((await provision()).body);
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

describe('custom plans for a partner’s customers', () => {
  const stored = (id: string) => Organization.findById(id).lean();

  it('provisions a customer on every offered plan, including the larger ones', async () => {
    for (const [index, plan] of (['business', 'scale'] as const).entries()) {
      const res = await provision({ plan, rnc: `13100006${index}`, externalRef: `big-${plan}` });

      expect(res.status).toBe(201);
      expect(partnerOrganizationResponseSchema.parse(res.body).organization.plan).toBe(plan);
    }
  });

  it('provisions a customer on a custom plan of the size it asks for, at BillingSoft’s price', async () => {
    const res = await provision({ plan: 'custom', customTransactions: 40_000 });

    expect(res.status).toBe(201);
    const { organization } = partnerOrganizationResponseSchema.parse(res.body);
    expect(organization).toMatchObject({ plan: 'custom', customTransactions: 40_000 });
    expect((await stored(organization.id))!.contract).toMatchObject({
      transactions: 40_000,
      monthlyPrice: 16_000,
    });
  });

  it('prices the custom plan from the price list: the largest plan’s price per transaction', async () => {
    await setPlanPrice('scale', 12_500, 'ops@billingsoft.net', context.clock.now());

    const res = await provision({ plan: 'custom', customTransactions: 30_000 });

    const { organization } = partnerOrganizationResponseSchema.parse(res.body);
    expect((await stored(organization.id))!.contract!.monthlyPrice).toBe(15_000);
  });

  it('shows the partner what the customer costs it: the plan 30% below retail, extras at full price', async () => {
    const created = partnerOrganizationResponseSchema.parse(
      (await provision({ plan: 'custom', customTransactions: 40_000 })).body,
    );

    const res = await api(partnerKey, created.organization.id).get('/subscription');

    const { subscription } = subscriptionResponseSchema.parse(res.body);
    expect(subscription).toMatchObject({
      plan: 'custom',
      billedBy: 'partner',
      charge: { price: 16_000, discountAmount: 4800, total: 11_200 },
      transactions: { included: 40_000, overageUnitPrice: 0.5 },
    });
  });

  it.each([
    [{ plan: 'custom' }, 'Indique las transacciones'],
    [{ plan: 'pro', customTransactions: 30_000 }, 'Solo el plan personalizado'],
    [{ plan: 'custom', customTransactions: 25_000 }, 'empieza en 30000'],
    [{ plan: 'custom', customTransactions: 31_000 }, 'múltiplos de 5000'],
  ])('refuses %j', async (overrides, message) => {
    const res = await provision(overrides as Partial<CreatePartnerOrganizationRequest>);

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });

  it('resizes it when the partner sends the new size, at BillingSoft’s price for it', async () => {
    const created = partnerOrganizationResponseSchema.parse(
      (await provision({ plan: 'custom', customTransactions: 40_000 })).body,
    );

    const res = await api(partnerKey).patch(`/partner/organizations/${created.organization.id}`, {
      plan: 'custom',
      customTransactions: 50_000,
    });

    expect(res.status).toBe(200);
    expect(partnerOrganizationResponseSchema.parse(res.body).organization.customTransactions).toBe(
      50_000,
    );
    const after = await stored(created.organization.id);
    expect(after!.contract).toMatchObject({ transactions: 50_000, monthlyPrice: 20_000 });
    const audits = await runWithTenant(partnerId, () =>
      AuditEvent.find({ action: 'partner.organization_updated' }),
    );
    expect(audits.at(-1)!.details).toMatchObject({
      customTransactions: { from: 40_000, to: 50_000 },
    });
  });

  it('moves a customer onto a custom plan from another, and back', async () => {
    const created = partnerOrganizationResponseSchema.parse((await provision()).body);

    const up = await api(partnerKey).patch(`/partner/organizations/${created.organization.id}`, {
      plan: 'custom',
      customTransactions: 30_000,
    });
    expect(partnerOrganizationResponseSchema.parse(up.body).organization).toMatchObject({
      plan: 'custom',
      customTransactions: 30_000,
    });

    const down = await api(partnerKey).patch(`/partner/organizations/${created.organization.id}`, {
      plan: 'scale',
    });
    const moved = partnerOrganizationResponseSchema.parse(down.body).organization;
    expect(moved.plan).toBe('scale');
    expect(moved.customTransactions).toBeUndefined();
    expect((await stored(created.organization.id))!.contract!.transactions).toBeUndefined();
  });

  it('lists the custom plan and the larger ones in the catalog, with how a custom plan is priced', async () => {
    const res = await api(partnerKey).get('/plans');

    const catalog = plansResponseSchema.parse(res.body);
    expect(catalog.plans.map((plan) => plan.id)).toEqual([
      'essential',
      'pro',
      'max',
      'business',
      'scale',
    ]);
    expect(catalog.customPlan).toMatchObject({
      minTransactions: 30_000,
      stepTransactions: 5000,
      stepPrice: 2000,
      overageUnitPrice: 0.5,
    });
  });
});

describe('adding a customer part-way through the partner’s cycle', () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** The partner’s cycle began on 22 October (the day the test clock starts) and ends on 22 November. */
  const added = () =>
    context.outbox.messages.filter((message) =>
      message.subject.startsWith('Organización agregada'),
    );

  beforeEach(async () => {
    await startPlanOn(partnerId, '2026-10-22');
    await Organization.updateOne({ _id: partnerId }, { email: 'socio@example.com' });
  });

  /** The partner’s first cycle is charged at once: the run would have, in the hour it began. */
  async function chargeFirstCycle() {
    const operator = await operatorClient(app);
    const res = await operator.post('/billing/charges/generate', {
      organizationId: String(partnerId),
    });
    expect(res.status).toBe(201);
    return operator;
  }

  it('charges nothing at once, however many days are left, and tells the partner when it will be', async () => {
    await chargeFirstCycle();
    context.clock.advance(5 * DAY);

    const res = await provision({ plan: 'pro' });

    expect(res.status).toBe(201);
    // Only the partner's first charge exists: a partner pays once a month.
    expect(await BillingCharge.countDocuments()).toBe(1);
    // 26 of the cycle’s 31 days: RD$560, the partner’s price for Pro, prorated, waits for the next.
    const customer = await Organization.findOne({ partnerId }).lean();
    expect(customer!.pendingProration).toMatchObject({
      plan: 'pro',
      days: 26,
      cycleDays: 31,
      amount: 469.68,
    });
    const [email] = added();
    expect(email!.text).toContain('No se genera un cobro ahora');
    expect(email!.text).toContain('22/11/2026');
    expect(email!.text).toContain('26 días');
    // 469.68 for the days, 560 for the cycle after: 1,029.68 for this customer in that charge.
    expect(email!.text).toContain('469.68');
    expect(email!.text).toContain('1,029.68');
  });

  it('says a customer added on the day the cycle began owes all of it, not a proration', async () => {
    await chargeFirstCycle();

    await provision({ plan: 'essential' });

    const customer = await Organization.findOne({ partnerId }).lean();
    expect(customer!.pendingProration).toMatchObject({ days: 31, cycleDays: 31, amount: 332.5 });
    expect(added()[0]!.text).toContain('el ciclo actual completo (31 días)');
  });

  it('has the customer’s full transactions from the day it is added', async () => {
    await chargeFirstCycle();
    context.clock.advance(20 * DAY);

    const res = partnerOrganizationResponseSchema.parse((await provision({ plan: 'pro' })).body);

    // The test clock is not the database's: the customer's plan started on the day it shows.
    await Organization.collection.updateOne(
      { partnerId },
      { $set: { 'contract.startedAt': context.clock.now() } },
    );

    const subscription = subscriptionResponseSchema.parse(
      (await api(partnerKey, res.organization.id).get('/subscription')).body,
    ).subscription;
    expect(subscription.transactions.included).toBe(1000);
    // Counted this calendar month, from the day it was added (11 November) to the 1st, whatever
    // day its partner is charged.
    expect(subscription.period.start).toBe('2026-11-11T04:00:00.000Z');
    expect(subscription.period.end).toBe('2026-12-01T04:00:00.000Z');
  });

  it('adds the days to the next monthly charge, and says what it comes to', async () => {
    await chargeFirstCycle();
    context.clock.advance(20 * DAY);

    await provision({ plan: 'pro' });

    // The test clock is not the database’s: the customer was added on the day it shows.
    await Organization.collection.updateOne(
      { partnerId },
      { $set: { createdAt: context.clock.now() } },
    );
    // 11 days left of 31.
    const customer = await Organization.findOne({ partnerId }).lean();
    expect(customer!.pendingProration).toMatchObject({
      plan: 'pro',
      days: 11,
      cycleDays: 31,
      amount: 198.71,
    });
    const [email] = added();
    expect(email!.text).toContain('11 días que quedan de su ciclo');
    expect(email!.text).toContain('22/11/2026');
    // 198.71 for the days, 560 for the cycle after: 758.71 for this customer in that charge.
    expect(email!.text).toContain('198.71');
    expect(email!.text).toContain('758.71');

    // The next charge carries it, with the customer’s full plan, and clears it.
    context.clock.advance(12 * DAY);
    // A session from before the days passed has expired.
    await (await operatorClient(app, 'later@billingsoft.net')).post('/billing/charges/run');
    const next = await BillingCharge.findOne({ subjectId: partnerId, cycleIndex: 1 }).lean();
    expect(next!.lines.map((line) => [line.quantity, line.amount])).toEqual([
      [1, 1500],
      [1, 560],
      [1, 198.71],
    ]);
    expect(await Organization.countDocuments({ pendingProration: { $exists: true } })).toBe(0);
  });

  it('charges nothing during the partner’s trial, and says the customer is in the first charge after it pays', async () => {
    await Organization.updateOne(
      { _id: partnerId },
      { trialEndsAt: new Date('2026-12-01T12:00:00Z') },
    );

    await provision({ plan: 'pro' });

    expect(await BillingCharge.countDocuments()).toBe(0);
    expect(await Organization.countDocuments({ pendingProration: { $exists: true } })).toBe(0);
    expect(added()[0]!.text).toContain('periodo de prueba');
  });

  it('keeps what a customer owes for its days even if it is deactivated before the next charge', async () => {
    await chargeFirstCycle();
    context.clock.advance(5 * DAY);
    const created = partnerOrganizationResponseSchema.parse(
      (await provision({ plan: 'pro' })).body,
    );

    await api(partnerKey).patch(`/partner/organizations/${created.organization.id}`, {
      isActive: false,
    });
    context.clock.advance(27 * DAY);
    await (await operatorClient(app, 'later@billingsoft.net')).post('/billing/charges/run');

    const next = await BillingCharge.findOne({ subjectId: partnerId, cycleIndex: 1 }).lean();
    // The platform fee and the days it was added for: it is not in the cycle after, being inactive.
    expect(next!.lines.map((line) => line.amount)).toEqual([1500, 469.68]);
  });

  it('still provisions the customer when the partner cannot be told', async () => {
    await Organization.updateOne({ _id: partnerId }, { $unset: { email: 1 } });
    await OrganizationMembership.deleteMany({ organizationId: partnerId });

    const res = await provision({ plan: 'pro' });

    expect(res.status).toBe(201);
    expect(added()).toHaveLength(0);
  });
});

describe('customers for testing', () => {
  const sandbox = (overrides: Partial<CreatePartnerOrganizationRequest> = {}) =>
    provision({ sandbox: true, rnc: undefined, ...overrides });
  const created = async (overrides: Partial<CreatePartnerOrganizationRequest> = {}) => {
    const res = await sandbox(overrides);
    expect(res.status).toBe(201);
    return partnerOrganizationResponseSchema.parse(res.body).organization;
  };
  const added = () =>
    context.outbox.messages.filter((message) =>
      message.subject.startsWith('Organización agregada'),
    );

  beforeEach(async () => {
    await startPlanOn(partnerId, '2026-10-22');
    await Organization.updateOne({ _id: partnerId }, { email: 'socio@example.com' });
  });

  it('is made with no RNC, which BillingSoft gives a placeholder no taxpayer has, in the test environment', async () => {
    const customer = await created({ externalRef: 'demo-1' });

    expect(customer).toMatchObject({ sandbox: true, environment: 'testecf', isActive: true });
    expect(customer.rnc).toMatch(/^000\d{6}$/);
    expect(await Organization.findById(customer.id)).toMatchObject({ sandbox: true });
  });

  it('asks for the RNC of a real customer, and refuses one for a customer for testing', async () => {
    const withRnc = await provision({ sandbox: true });
    const without = await provision({ rnc: undefined });

    expect(withRnc.status).toBe(400);
    expect(without.status).toBe(400);
    expect(await Organization.countDocuments({ partnerId })).toBe(0);
  });

  it('costs nothing: no proration, no email of one, no line on the partner’s charge or statement', async () => {
    await created({ plan: 'pro' });

    expect(await Organization.countDocuments({ pendingProration: { $exists: true } })).toBe(0);
    expect(added()).toHaveLength(0);
    const operator = await operatorClient(app);
    await operator.post('/billing/charges/generate', { organizationId: String(partnerId) });
    context.clock.advance(31 * 24 * 60 * 60 * 1000);
    await (await operatorClient(app, 'later@billingsoft.net')).post('/billing/charges/run');
    const charges = await BillingCharge.find({ subjectId: partnerId })
      .sort({ cycleIndex: 1 })
      .lean();
    expect(charges.length).toBeGreaterThan(1);
    for (const charge of charges) expect(charge.lines.map((line) => line.amount)).toEqual([1500]);
    const statement = await api(partnerKey).get('/partner/statement');
    expect(partnerStatementResponseSchema.parse(statement.body).statement.customers).toEqual([]);
  });

  it('is limited to five, and room is made by deleting one', async () => {
    const all = [];
    for (let i = 1; i <= 5; i++) all.push(await created({ externalRef: `demo-${i}` }));

    const sixth = await sandbox({ externalRef: 'demo-6' });
    expect(sixth.status).toBe(409);

    expect((await api(partnerKey).delete(`/partner/organizations/${all[0]!.id}`)).status).toBe(204);
    expect((await sandbox({ externalRef: 'demo-6' })).status).toBe(201);
  });

  it('does not count among the customers of a partner’s trial', async () => {
    await Organization.updateOne(
      { _id: partnerId },
      { trialEndsAt: new Date('2026-12-30T12:00:00Z') },
    );
    for (let i = 1; i <= 3; i++) {
      expect((await provision({ rnc: `13100005${i}`, externalRef: `real-${i}` })).status).toBe(201);
    }

    expect((await provision({ rnc: '131000059', externalRef: 'real-4' })).status).toBe(402);
    expect((await sandbox({ externalRef: 'demo-1' })).status).toBe(201);
  });

  it('cannot be certified, nor moved out of the test environment by an operator', async () => {
    const customer = await created();

    const start = await api(partnerKey, customer.id).post('/certification/start');
    expect(start.status).toBe(409);
    const operator = await operatorClient(app);
    const moved = await operator.patch(`/organizations/${customer.id}`, { ambiente: 'certecf' });
    expect(moved.status).toBe(409);
    const renamed = await operator.patch(`/organizations/${customer.id}`, { rnc: '131000077' });
    expect(renamed.status).toBe(409);
    expect(await Organization.findById(customer.id)).toMatchObject({
      ambiente: 'testecf',
      rnc: customer.rnc,
    });
  });

  describe('becoming a real customer', () => {
    it('takes its RNC, is billed from then, and is on the partner’s next charge for its days and then in full', async () => {
      const customer = await created({ plan: 'pro', externalRef: 'demo-1' });
      context.clock.advance(5 * 24 * 60 * 60 * 1000);

      const res = await api(partnerKey).patch(`/partner/organizations/${customer.id}`, {
        sandbox: false,
        rnc: '131000088',
      });

      expect(res.status).toBe(200);
      expect(partnerOrganizationResponseSchema.parse(res.body).organization).toMatchObject({
        sandbox: false,
        rnc: '131000088',
        environment: 'testecf',
      });
      const stored = await Organization.findById(customer.id).lean();
      expect(stored!.sandbox).toBeUndefined();
      expect(stored!.billableSince).toBeInstanceOf(Date);
      expect(stored!.pendingProration).toMatchObject({ plan: 'pro', days: 26, cycleDays: 31 });
      expect(added()).toHaveLength(1);
      const audit = await runWithTenant(partnerId, () =>
        AuditEvent.findOne({ action: 'partner.organization_updated' }).lean(),
      );
      expect(audit!.details).toMatchObject({
        sandbox: { from: true, to: false },
        rnc: { from: customer.rnc, to: '131000088' },
      });
    });

    it('is refused for a customer that is real already, and for an RNC another Organization has', async () => {
      const real = partnerOrganizationResponseSchema.parse((await provision()).body).organization;
      const customer = await created({ externalRef: 'demo-1' });

      const again = await api(partnerKey).patch(`/partner/organizations/${real.id}`, {
        sandbox: false,
        rnc: '131000088',
      });
      const taken = await api(partnerKey).patch(`/partner/organizations/${customer.id}`, {
        sandbox: false,
        rnc: real.rnc,
      });

      expect(again.status).toBe(409);
      expect(taken.status).toBe(409);
      expect(await Organization.findById(customer.id)).toMatchObject({ sandbox: true });
    });

    it('needs the RNC, and the RNC needs it: a real customer’s does not change', async () => {
      const customer = await created({ externalRef: 'demo-1' });
      const real = partnerOrganizationResponseSchema.parse((await provision()).body).organization;

      const noRnc = await api(partnerKey).patch(`/partner/organizations/${customer.id}`, {
        sandbox: false,
      });
      const rncOnly = await api(partnerKey).patch(`/partner/organizations/${real.id}`, {
        rnc: '131000088',
      });

      expect([noRnc.status, rncOnly.status]).toEqual([400, 400]);
    });
  });

  describe('deleting it', () => {
    it('removes it and everything it holds, and says so in the partner’s trail', async () => {
      const customer = await created({ externalRef: 'demo-1' });
      const other = await created({ externalRef: 'demo-2' });
      for (const id of [customer.id, other.id]) {
        // Registering it also leaves a record in the customer's own audit trail.
        await api(partnerKey, id).put('/webhook', { url: 'https://8.8.8.8/hook' });
      }

      const res = await api(partnerKey).delete(`/partner/organizations/${customer.id}`);

      expect(res.status).toBe(204);
      expect(await Organization.findById(customer.id)).toBeNull();
      const left = await inPlatform(async () => ({
        webhooks: (await WebhookEndpoint.find().lean()).map((e) => String(e.organizationId)),
        audit: (await AuditEvent.find({ action: 'webhook.set' }).lean()).map((e) =>
          String(e.organizationId),
        ),
      }));
      // The other test customer’s records are untouched.
      expect(left.webhooks).toEqual([other.id]);
      expect(left.audit).toEqual([other.id]);
      expect(await Organization.findById(other.id)).not.toBeNull();
      const trail = await runWithTenant(partnerId, () =>
        AuditEvent.findOne({ action: 'partner.organization_deleted' }).lean(),
      );
      expect(trail!.details).toMatchObject({
        id: customer.id,
        rnc: customer.rnc,
        sandbox: true,
        removed: { WebhookEndpoint: 1, AuditEvent: 1 },
      });
    });

    it('is refused for a real customer, which is deactivated instead, and keeps it', async () => {
      const real = partnerOrganizationResponseSchema.parse((await provision()).body).organization;

      const res = await api(partnerKey).delete(`/partner/organizations/${real.id}`);

      expect(res.status).toBe(409);
      expect(await Organization.findById(real.id)).not.toBeNull();
    });

    it('is refused when it ever had a document in production, whatever it is called', async () => {
      const customer = await created();
      await Organization.updateOne({ _id: customer.id }, { ambiente: 'ecf' });

      const res = await api(partnerKey).delete(`/partner/organizations/${customer.id}`);

      expect(res.status).toBe(409);
      expect(await Organization.findById(customer.id)).not.toBeNull();
    });

    it('never reaches another partner’s customer', async () => {
      const other = await billingOrganization(context, '131000002');
      await Organization.updateOne({ _id: other.organizationId }, { plan: 'partner' });
      const otherKey = (await keyFor(other.admin)).key;
      const theirs = partnerOrganizationResponseSchema.parse(
        (
          await api(otherKey).post('/partner/organizations', {
            ...NEW_CUSTOMER,
            sandbox: true,
            rnc: undefined,
          })
        ).body,
      ).organization;

      const res = await api(partnerKey).delete(`/partner/organizations/${theirs.id}`);

      expect(res.status).toBe(404);
      expect(await Organization.findById(theirs.id)).not.toBeNull();
    });
  });
});
