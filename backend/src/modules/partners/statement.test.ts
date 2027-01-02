import {
  createdApiKeyResponseSchema,
  issueDocumentResponseSchema,
  ORGANIZATION_HEADER,
  partnerStatementResponseSchema,
  type PartnerStatement,
  type PlanId,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  billingOrganization,
  billingTestApp,
  setTestPrices,
  startPlanOn,
  type BillingTestApp,
} from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { runWithTenant } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';

useTestDatabase();

let context: BillingTestApp;
let app: Express;
let partnerId: Types.ObjectId;
let partnerAdmin: DashboardUser;
let partnerKey: string;
let customerId: string;
let templateId: string;
let customers = 0;

beforeEach(async () => {
  await setTestPrices();
  customers = 0;
  context = billingTestApp();
  ({ app } = context);
  const partner = await billingOrganization(context, '131000001');
  partnerId = partner.organizationId;
  partnerAdmin = partner.admin;
  customerId = partner.customerId;
  await Organization.updateOne({ _id: partnerId }, { plan: 'partner' });
  await startPlanOn(partnerId);
  partnerKey = createdApiKeyResponseSchema.parse(
    (await partnerAdmin.post('/api-keys', { name: 'Pilloto' })).body,
  ).key;
  const issued = await partnerAdmin.post('/invoices', {
    type: '31',
    customerId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ name: 'Servicio', kind: 'service', quantity: '1', unitPrice: '100', tax: 'itbis18' }],
  });
  expect(issued.status).toBe(201);
  templateId = issueDocumentResponseSchema.parse(issued.body).document.id;
  // Only what is issued to production counts. This Organization is not a production issuer (that
  // needs DGII's certification), so its document is marked as production once stored; the copies
  // the tests seed from it are production documents too.
  await EcfDocument.collection.updateOne(
    { _id: new Types.ObjectId(templateId) },
    { $set: { environment: 'ecf' } },
  );
});

/** A customer the partner provisioned, on `plan`, that has issued `documents` this month. */
async function customer(
  plan: PlanId,
  documents = 0,
  organization: Record<string, unknown> = {},
  documentFields: Record<string, unknown> = {},
) {
  const n = ++customers;
  const created = await Organization.create({
    razonSocial: `Cliente ${n}`,
    rnc: String(900000000 + n),
    plan,
    partnerId,
    externalRef: `tenant-${n}`,
    ...organization,
  });
  await startPlanOn(created._id);
  await seed(created._id, documents, documentFields);
  return created._id;
}

let seeded = 0;
/** `count` documents of Organization `id`, issued on the test clock's day unless told otherwise. */
async function seed(id: Types.ObjectId, count: number, fields: Record<string, unknown> = {}) {
  if (count === 0) return;
  const original = await runWithTenant(partnerId, () => EcfDocument.findById(templateId).lean());
  const { _id, organizationId, ...copy } = original!;
  void _id;
  void organizationId;
  await runWithTenant(id, () =>
    EcfDocument.insertMany(
      Array.from({ length: count }, () => ({
        ...copy,
        encf: `E31${String(8_000_000_000 + ++seeded)}`,
        ...fields,
      })),
    ),
  );
}

const statementOf = async (): Promise<PartnerStatement> => {
  const res = await request(app)
    .get('/v1/partner/statement')
    .set('Authorization', `Bearer ${partnerKey}`);
  expect(res.status).toBe(200);
  return partnerStatementResponseSchema.parse(res.body).statement;
};

describe('a partner’s statement', () => {
  it('is the platform fee alone for a partner with no customers yet', async () => {
    const statement = await statementOf();

    expect(statement).toMatchObject({
      currency: 'DOP',
      // Its cycle began on 1 October and ends on 1 November, in Dominican time.
      period: { start: '2026-10-01T04:00:00.000Z', end: '2026-11-01T04:00:00.000Z' },
      platform: {
        plan: 'partner',
        charge: { price: 1500, discountAmount: 0, total: 1500 },
        // The invoice the beforeEach issued is the partner's own transaction.
        transactions: { used: 1, included: 3000, extra: 0 },
        overageAmount: 0,
      },
      customers: [],
      totals: { monthly: 1500 },
    });
  });

  it('adds every customer’s plan at 30% below retail and its extra transactions to the fee', async () => {
    const small = await customer('essential', 302);
    await customer('pro', 10);

    const statement = await statementOf();

    expect(statement.customers.map((line) => line.id)).toEqual([
      String(small),
      expect.any(String) as string,
    ]);
    expect(statement.customers[0]).toMatchObject({
      externalRef: 'tenant-1',
      razonSocial: 'Cliente 1',
      plan: 'essential',
      charge: { price: 475, discountAmount: 142.5, total: 332.5 },
      // 302 of the 300 included: two extra, at the retail rate (the discount is on the plan only).
      transactions: { used: 302, included: 300, extra: 2 },
      overageAmount: 9.5,
    });
    expect(statement.customers[1]).toMatchObject({
      plan: 'pro',
      charge: { price: 800, discountAmount: 240, total: 560 },
      transactions: { used: 10, included: 1000, extra: 0 },
      overageAmount: 0,
    });
    // 1,500 fee + 332.50 + 560 + 9.50 of extra transactions.
    expect(statement.totals).toEqual({ monthly: 2402 });
  });

  it('adds the partner’s own extra transactions: its allowance is 3,000', async () => {
    await seed(partnerId, 3001);

    const statement = await statementOf();

    expect(statement.platform).toMatchObject({
      transactions: { used: 3002, included: 3000, extra: 2 },
      overageAmount: 3,
    });
    expect(statement.totals.monthly).toBe(1503);
  });

  it('adds what a customer added part-way through the cycle owes for its days to the total, and shows it on its line', async () => {
    const id = await customer('pro');
    await Organization.updateOne(
      { _id: id },
      {
        pendingProration: {
          plan: 'pro',
          days: 10,
          cycleDays: 31,
          amount: 180.65,
          since: context.clock.now(),
        },
      },
    );

    const statement = await statementOf();

    expect(statement.customers[0]).toMatchObject({ plan: 'pro', prorated: 180.65 });
    // 1,500 fee + 560 for the plan + 180.65 for the days it already had.
    expect(statement.totals.monthly).toBe(2240.65);
  });

  it('charges a customer the partner has on a custom plan nothing: it is quoted', async () => {
    await customer('custom', 50);

    const statement = await statementOf();

    expect(statement.customers[0]).toMatchObject({
      plan: 'custom',
      charge: null,
      transactions: { used: 50, included: null, extra: 0 },
      overageAmount: null,
    });
    expect(statement.totals.monthly).toBe(1500);
  });

  it.each(['testecf', 'certecf'] as const)(
    'does not count what is issued to the %s environment: it has no legal value',
    async (environment) => {
      await customer('essential', 400, {}, { environment });

      const statement = await statementOf();

      expect(statement.customers[0]).toMatchObject({
        transactions: { used: 0, extra: 0 },
        overageAmount: 0,
      });
      expect(statement.totals.monthly).toBe(1832.5);
    },
  );

  it('counts this month’s transactions only', async () => {
    await customer('essential', 301, {}, { issuedOn: '2026-09-30' });
    await customer('essential', 2, {}, { issuedOn: '2026-11-01' });

    const statement = await statementOf();

    expect(statement.customers.map((line) => line.transactions.used)).toEqual([0, 0]);
  });

  it('counts every plan’s transactions in the calendar month, from the day its plan started, and names it', async () => {
    // The partner is charged on the 15th: that is not where its customers' transactions are counted.
    await startPlanOn(partnerId, '2026-09-15');
    const id = await customer('essential');
    await startPlanOn(id, '2026-10-12');
    // Before the month, before this customer's plan, and in the month: only the last counts.
    await seed(id, 2, { issuedOn: '2026-09-28' });
    await seed(id, 4, { issuedOn: '2026-10-10' });
    await seed(id, 3, { issuedOn: '2026-10-20' });

    const statement = await statementOf();

    expect(statement.customers[0]!.transactions.used).toBe(3);
    expect(statement.period).toEqual({
      start: '2026-10-01T04:00:00.000Z',
      end: '2026-11-01T04:00:00.000Z',
    });
  });

  it('says the day the partner is charged next, which is not where its transactions are counted', async () => {
    await startPlanOn(partnerId, '2026-09-15');

    const statement = await statementOf();

    // 22 October: charged on the 15th, counted from the 1st.
    expect(statement.nextChargeOn).toBe('2026-11-15');
    expect(statement.period.start).toBe('2026-10-01T04:00:00.000Z');
  });

  it('leaves out a deactivated customer, which is no longer charged', async () => {
    await customer('max', 0, { isActive: false });
    await customer('essential');

    const statement = await statementOf();

    expect(statement.customers.map((line) => line.plan)).toEqual(['essential']);
    expect(statement.totals.monthly).toBe(1832.5);
  });

  it('is its own: another partner’s customers and Organizations nobody provisioned are not in it', async () => {
    const other = await billingOrganization(context, '131000002');
    await Organization.updateOne({ _id: other.organizationId }, { plan: 'partner' });
    await Organization.create({
      razonSocial: 'De otro socio',
      rnc: '900000099',
      plan: 'max',
      partnerId: other.organizationId,
      externalRef: 'x',
    });
    await customer('essential');

    const statement = await statementOf();

    expect(statement.customers.map((line) => line.razonSocial)).toEqual(['Cliente 1']);
  });

  it('agrees with what each customer sees of its own subscription', async () => {
    const id = await customer('essential', 302);

    const own = await request(app)
      .get('/v1/subscription')
      .set('Authorization', `Bearer ${partnerKey}`)
      .set(ORGANIZATION_HEADER, String(id));
    const line = (await statementOf()).customers[0]!;

    expect(own.body).toMatchObject({
      subscription: {
        charge: line.charge,
        transactions: {
          used: line.transactions.used,
          extra: line.transactions.extra,
          overageAmount: line.overageAmount,
        },
      },
    });
  });
});

describe('who may read it', () => {
  it('is refused to a key that is not a partner’s, and to one naming a customer', async () => {
    const stranger = await billingOrganization(context, '131000003');
    await Organization.updateOne({ _id: stranger.organizationId }, { plan: 'custom' });
    const strangerKey = createdApiKeyResponseSchema.parse(
      (await stranger.admin.post('/api-keys', { name: 'ERP' })).body,
    ).key;
    const id = await customer('essential');

    const notAPartner = await request(app)
      .get('/v1/partner/statement')
      .set('Authorization', `Bearer ${strangerKey}`);
    const forACustomer = await request(app)
      .get('/v1/partner/statement')
      .set('Authorization', `Bearer ${partnerKey}`)
      .set(ORGANIZATION_HEADER, String(id));
    const noKey = await request(app).get('/v1/partner/statement');

    expect([notAPartner.status, forACustomer.status, noKey.status]).toEqual([403, 400, 401]);
  });

  it('is shown in the dashboard to those who manage the partner’s subscription', async () => {
    await customer('pro');

    const res = await partnerAdmin.get('/partner/statement');

    expect(res.status).toBe(200);
    const statement = partnerStatementResponseSchema.parse(res.body).statement;
    expect(statement.customers).toHaveLength(1);
    expect(statement.totals.monthly).toBe(2060);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is not shown in the dashboard to others, nor to an Organization that is not a partner', async () => {
    const accountant = await dashboardUser(app, partnerId, ['billing.invoices.view']);
    const ordinary = await billingOrganization(context, '131000004');
    await Organization.updateOne({ _id: ordinary.organizationId }, { plan: 'pro' });

    expect((await accountant.get('/partner/statement')).status).toBe(403);
    expect((await ordinary.admin.get('/partner/statement')).status).toBe(403);
  });
});
