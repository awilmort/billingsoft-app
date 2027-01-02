import {
  billingOverviewSchema,
  billingRequestsResponseSchema,
  platformOrganizationResponseSchema,
  subscriptionResponseSchema,
  type Subscription,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  billingOrganization,
  billingTestApp,
  setTestPrices,
  startPlanOn,
  type BillingTestApp,
} from '../../../test/billing';
import type { DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { productionTemplate, seedTransactions } from '../../../test/usage';
import { AuditEvent } from '../audit/auditEvent.model';
import { BillingSettingsModel } from '../billing/billingSettings.model';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';

useTestDatabase();

const NOTIFY = 'finanzas@billingsoft.test';

let context: BillingTestApp;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let operator: OperatorClient;

beforeEach(async () => {
  await setTestPrices();
  context = billingTestApp();
  ({ organizationId, admin } = await billingOrganization(context, '131000001'));
  await BillingSettingsModel.create({ notifyEmail: NOTIFY });
  await Organization.updateOne(
    { _id: organizationId },
    { plan: 'scale', email: 'panaderia@example.com' },
  );
  operator = await operatorClient(context.app);
});

const subscription = async (): Promise<Subscription> =>
  subscriptionResponseSchema.parse((await admin.get('/subscription')).body).subscription;

const assign = (body: object) => operator.patch(`/organizations/${String(organizationId)}`, body);

describe('asking for a custom plan', () => {
  it('is kept, audited, shown, and told to the Organization and to the operators', async () => {
    const res = await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    expect(res.status).toBe(204);
    expect((await subscription()).customPlanRequest).toMatchObject({ transactions: 35_000 });
    const audits = await runWithTenant(organizationId, () =>
      AuditEvent.find({ action: 'subscription.custom_plan_requested' }),
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.details).toMatchObject({ transactions: 35_000 });
    const to = context.outbox.messages.map((message) => message.to);
    expect(to).toContain('panaderia@example.com');
    expect(to).toContain(NOTIFY);
    const listed = await operator.get(`/organizations/${String(organizationId)}`);
    expect(
      platformOrganizationResponseSchema.parse(listed.body).organization.customPlanRequest,
    ).toMatchObject({
      transactions: 35_000,
    });
  });

  it('asking again changes the size asked for, and asking the same changes nothing', async () => {
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });
    context.outbox.messages.length = 0;

    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });
    expect(context.outbox.messages).toHaveLength(0);
    await admin.post('/subscription/custom-plan-request', { transactions: 40_000 });

    expect((await subscription()).customPlanRequest).toMatchObject({ transactions: 40_000 });
  });

  it.each([
    [25_000, 'empieza en 30000'],
    [32_000, 'múltiplos de 5000'],
    [2_000_000, 'escríbanos'],
  ])(
    'refuses %i transactions: not a size a custom plan comes in',
    async (transactions, message) => {
      const res = await admin.post('/subscription/custom-plan-request', { transactions });

      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(message);
      expect((await subscription()).customPlanRequest).toBeUndefined();
    },
  );

  it('can be withdrawn', async () => {
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    const res = await admin.delete('/subscription/custom-plan-request');

    expect(res.status).toBe(204);
    expect((await subscription()).customPlanRequest).toBeUndefined();
  });

  it('is for the Organization that pays BillingSoft: a partner’s customer asks its partner', async () => {
    const partner = await billingOrganization(context, '131000002');
    await Organization.updateOne({ _id: partner.organizationId }, { plan: 'partner' });
    await Organization.updateOne(
      { _id: organizationId },
      { partnerId: partner.organizationId, externalRef: 't1' },
      { overwriteImmutable: true },
    );

    const res = await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    expect(res.status).toBe(403);
  });

  it('refuses the size it already has', async () => {
    await assign({ customContract: { transactions: 35_000 } });

    const res = await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    expect(res.status).toBe(409);
  });
});

describe('what the operator is told', () => {
  it('lists every request waiting, oldest first, and counts them in the billing overview', async () => {
    await Organization.updateOne(
      { _id: organizationId },
      { plan: 'custom', email: 'x@example.com' },
    );
    await admin.post('/subscription/cancellation-request', {});
    context.clock.advance(60_000);
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    const { requests } = billingRequestsResponseSchema.parse(
      (await operator.get('/billing/requests')).body,
    );
    const overview = billingOverviewSchema.parse((await operator.get('/billing/overview')).body);

    expect(requests.map((request) => request.kind)).toEqual(['cancellation', 'custom_plan']);
    expect(requests[1]).toMatchObject({ transactions: 35_000, organization: { rnc: '131000001' } });
    expect(overview.requests).toBe(2);
  });

  it('forgets a request once it is answered', async () => {
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    await assign({ customContract: { transactions: 35_000 } });

    const { requests } = billingRequestsResponseSchema.parse(
      (await operator.get('/billing/requests')).body,
    );
    expect(requests).toEqual([]);
  });
});

describe('an operator assigning a custom contract', () => {
  it('puts the Organization on a custom plan at the price list’s price for its size, answering its request', async () => {
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    const res = await assign({ customContract: { transactions: 35_000 } });

    expect(res.status).toBe(200);
    const { organization } = platformOrganizationResponseSchema.parse(res.body);
    expect(organization).toMatchObject({
      plan: 'custom',
      contract: { transactions: 35_000, monthlyPrice: 14_000 },
    });
    expect(organization.customPlanRequest).toBeUndefined();
    const current = await subscription();
    expect(current).toMatchObject({
      plan: 'custom',
      prepaid: false,
      charge: { price: 14_000, total: 14_000 },
      transactions: { included: 35_000, overageUnitPrice: 0.5 },
      users: { limit: null },
    });
  });

  it('can agree another price than the list’s', async () => {
    const res = await assign({ customContract: { transactions: 30_000, monthlyPrice: 10_500 } });

    expect(platformOrganizationResponseSchema.parse(res.body).organization.contract).toMatchObject({
      monthlyPrice: 10_500,
    });
  });

  it('resizing it starts a new cycle from now, at the price for the new size', async () => {
    await assign({ customContract: { transactions: 30_000 } });
    const before = (await Organization.findById(organizationId).lean())!.contract!.startedAt;

    await assign({ customContract: { transactions: 40_000 } });

    const stored = await Organization.findById(organizationId).lean();
    expect(stored!.contract).toMatchObject({ transactions: 40_000, monthlyPrice: 16_000 });
    expect(stored!.contract!.startedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it('changes nothing when the contract is the one it has', async () => {
    await assign({ customContract: { transactions: 30_000 } });
    const before = (await Organization.findById(organizationId).lean())!.contract!.startedAt;

    await assign({ customContract: { transactions: 30_000 } });

    expect((await Organization.findById(organizationId).lean())!.contract!.startedAt).toEqual(
      before,
    );
  });

  it('moving to a plan drops the contract’s transactions: it is the plan’s from then on', async () => {
    await assign({ customContract: { transactions: 30_000 } });

    await operator.patch(`/organizations/${String(organizationId)}`, { plan: 'business' });

    const stored = await Organization.findById(organizationId).lean();
    expect(stored!.plan).toBe('business');
    expect(stored!.contract!.transactions).toBeUndefined();
    expect(stored!.contract!.monthlyPrice).toBe(4500);
  });

  it.each([
    [{ customContract: { transactions: 30_100 } }, 'múltiplos de 5000'],
    [{ customContract: { transactions: 30_000 }, plan: 'max' }, 'no envíe también el plan'],
  ])('refuses %j', async (body, message) => {
    const res = await assign(body);

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });

  it('is not for a partner', async () => {
    await Organization.updateOne({ _id: organizationId }, { plan: 'partner' });

    expect((await assign({ customContract: { transactions: 30_000 } })).status).toBe(409);
  });

  it('declines a request with `customPlanRequest: null`', async () => {
    await admin.post('/subscription/custom-plan-request', { transactions: 35_000 });

    const res = await assign({ customPlanRequest: null });

    expect(res.status).toBe(200);
    expect((await subscription()).customPlanRequest).toBeUndefined();
    expect((await subscription()).plan).toBe('scale');
  });
});

describe('what the app recommends', () => {
  const issue = async (plan: 'max' | 'scale', count: number) => {
    const source = await billingOrganization(context, '131000200');
    const template = await productionTemplate(source.admin, source.customerId);
    // Billed by hand: its transactions are those of the calendar month.
    await Organization.updateOne({ _id: organizationId }, { plan, 'billing.manual': true });
    await startPlanOn(organizationId);
    await seedTransactions(source.organizationId, template, organizationId, count, {
      issuedOn: '2026-10-05',
    });
  };

  it('says nothing while the plan covers the month', async () => {
    await issue('max', 2900);

    expect((await subscription()).recommendation).toBeNull();
  });

  it('suggests the plan that would have cost less this month, with what it would have cost', async () => {
    await issue('max', 6000);

    expect((await subscription()).recommendation).toEqual({
      plan: 'business',
      transactions: 10_000,
      monthlyPrice: 4500,
      currentMonthTotal: 6000,
    });
  });

  it('suggests a custom plan beyond the largest plan', async () => {
    await issue('scale', 40_000);

    expect((await subscription()).recommendation).toMatchObject({
      plan: 'custom',
      transactions: 40_000,
      monthlyPrice: 16_000,
    });
  });
});
