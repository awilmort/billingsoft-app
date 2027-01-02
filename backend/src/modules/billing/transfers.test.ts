import {
  billingOrganizationListResponseSchema,
  billingOverviewSchema,
  billingRequestsResponseSchema,
  ownChargesResponseSchema,
  paymentResponseSchema,
  subscriptionResponseSchema,
  transferInstructionsResponseSchema,
  transferQuoteResponseSchema,
  transferReportedResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TestClock, TestOutbox } from '../../../test/app';
import {
  authorizeSequences,
  billingOrganization,
  billingTestApp,
  setTestPrices,
} from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { FakeHandyPay } from '../../../test/fakeHandyPay';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { AuditEvent } from '../audit/auditEvent.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { BillingCharge } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import { BillingSettingsModel } from './billingSettings.model';
import { TransferRequest } from './transferRequest.model';

useTestDatabase();

const ISSUER_RNC = '131000099';
const NOTIFY = 'finanzas@billingsoft.test';
const TODAY = new Date('2026-11-13T15:00:00Z');
const DAY = 24 * 60 * 60_000;

let app: Express;
let clock: TestClock;
let outbox: TestOutbox;
let operator: OperatorClient;
let provider: FakeHandyPay;
let customerId: Types.ObjectId;
let customer: DashboardUser;

beforeEach(async () => {
  await setTestPrices();
  provider = new FakeHandyPay();
  const context = billingTestApp(
    { DGII_DIRECTORY_RNC: ISSUER_RNC, HANDYPAY_WEBHOOK_SECRET: 'whsec_transfers' },
    { collectionProvider: provider },
  );
  ({ app, clock, outbox } = context);
  clock.advance(TODAY.getTime() - clock.now().getTime());
  const issuer = await billingOrganization(context, ISSUER_RNC);
  await Organization.updateOne(
    { _id: issuer.organizationId },
    { ambiente: 'ecf', plan: 'partner' },
  );
  await authorizeSequences(issuer.admin);
  operator = await operatorClient(app);
  await BillingSettingsModel.create({
    notifyEmail: NOTIFY,
    tax: 'itbis18',
    paymentInstructions: 'Banco Popular, cuenta corriente 123456',
    receiptPhone: '809-555-0100',
  });

  const created = await Organization.create({
    razonSocial: 'Hotel Ejemplo, S.R.L.',
    rnc: '131000301',
    plan: 'essential',
    address: 'Calle El Conde 1',
    email: 'hotel@example.com',
    trialEndsAt: new Date('2026-11-25T12:00:00Z'),
  });
  customerId = created._id;
  customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
  outbox.messages.length = 0;
});

const organization = () => Organization.findById(customerId).then((found) => found!);
const alerts = () => outbox.messages.filter((message) => message.to === NOTIFY);

const choose = (body: Record<string, unknown> = {}) =>
  customer.post('/subscription/transfer', {
    plan: 'pro',
    billingInterval: 'monthly',
    acceptTerms: true,
    ...body,
  });

describe('how to pay by transfer', () => {
  it('is where the settings say to send the money and the receipt', async () => {
    const res = await customer.get('/subscription/transfer');

    expect(res.status).toBe(200);
    expect(transferInstructionsResponseSchema.parse(res.body)).toEqual({
      available: true,
      instructions: 'Banco Popular, cuenta corriente 123456',
      receiptPhone: '809-555-0100',
    });
  });

  it('is not offered until the settings say where to pay, and then it is refused', async () => {
    await BillingSettingsModel.updateOne({}, { $set: { paymentInstructions: '  ' } });

    const instructions = await customer.get('/subscription/transfer');
    const quote = await customer.get('/subscription/transfer/quote?plan=pro');
    const chosen = await choose();

    expect(transferInstructionsResponseSchema.parse(instructions.body).available).toBe(false);
    expect([quote.status, chosen.status]).toEqual([409, 409]);
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('quotes the plan with its ITBIS and no card fee', async () => {
    const res = await customer.get('/subscription/transfer/quote?plan=pro&billingInterval=monthly');

    expect(res.status).toBe(200);
    expect(transferQuoteResponseSchema.parse(res.body)).toMatchObject({
      plan: 'pro',
      billingInterval: 'monthly',
      quote: {
        lines: [{ kind: 'plan', amount: 800 }],
        subtotal: 800,
        itbis: 144,
        total: 944,
      },
    });
  });

  it('quotes a year at 10% below twelve months', async () => {
    const res = await customer.get('/subscription/transfer/quote?plan=pro&billingInterval=annual');

    expect(transferQuoteResponseSchema.parse(res.body).quote).toMatchObject({
      subtotal: 8640,
      total: 10_195.2,
    });
  });
});

describe('choosing to pay by transfer', () => {
  it('subscribes from today, charges the plan in full, and asks an operator to confirm the transfer', async () => {
    const res = await choose();

    expect(res.status).toBe(201);
    expect(transferReportedResponseSchema.parse(res.body).transfer).toMatchObject({
      status: 'pending',
    });
    const after = await organization();
    expect(after).toMatchObject({ plan: 'pro', billingInterval: 'monthly' });
    expect(after.billing?.manual).toBe(true);
    expect(after.trialEndsAt).toBeUndefined();
    expect(after.contract).toMatchObject({ monthlyPrice: 800, startedAt: clock.now() });
    const charge = await BillingCharge.findOne({ organizationId: customerId });
    expect(charge).toMatchObject({
      kind: 'monthly',
      cycleIndex: 0,
      cycleStart: '2026-11-13',
      total: 944,
      status: 'open',
    });
    expect(await TransferRequest.countDocuments({ chargeId: charge!._id, status: 'pending' })).toBe(
      1,
    );
    const [alert] = alerts();
    expect(alert!.subject).toBe('Hay una transferencia por confirmar');
    expect(alert!.text).toContain(charge!.number);
    expect(
      await runWithTenant(customerId, () =>
        AuditEvent.countDocuments({ action: 'subscription.transfer_chosen' }),
      ),
    ).toBe(1);
  });

  it('lets it work from that moment, before anyone has confirmed anything', async () => {
    await choose();

    const subscription = subscriptionResponseSchema.parse(
      (await customer.get('/subscription')).body,
    ).subscription;

    expect(subscription).toMatchObject({ plan: 'pro', prepaid: false, status: 'active' });
    expect(subscription.lockedReason).toBeUndefined();
  });

  it('charges a whole year when it chooses to pay by the year', async () => {
    await choose({ billingInterval: 'annual' });

    expect(await BillingCharge.findOne({ organizationId: customerId })).toMatchObject({
      subtotal: 8640,
      total: 10_195.2,
    });
    expect(await organization()).toMatchObject({ billingInterval: 'annual' });
  });

  it('charges the price it contracted for the plan and interval it has, and today’s for another', async () => {
    await Organization.updateOne(
      { _id: customerId },
      {
        plan: 'pro',
        billingInterval: 'monthly',
        contract: { monthlyPrice: 700, startedAt: new Date('2026-10-01T04:00:00Z') },
      },
    );

    expect((await choose()).status).toBe(201);

    expect(await BillingCharge.findOne({ organizationId: customerId })).toMatchObject({
      subtotal: 700,
    });
    expect(await organization()).toMatchObject({
      contract: { monthlyPrice: 700, startedAt: clock.now() },
    });

    await BillingCharge.deleteMany({ organizationId: customerId });
    await TransferRequest.deleteMany({ organizationId: customerId });
    expect((await choose({ plan: 'max' })).status).toBe(201);
    expect(await organization()).toMatchObject({ contract: { monthlyPrice: 1500 } });
  });

  it('applies the discount an operator granted it', async () => {
    await Organization.updateOne({ _id: customerId }, { discount: { kind: 'percent', value: 10 } });

    await choose();

    expect(await BillingCharge.findOne({ organizationId: customerId })).toMatchObject({
      subtotal: 720,
    });
  });

  it('asks it to accept the terms', async () => {
    const res = await customer.post('/subscription/transfer', {
      plan: 'pro',
      billingInterval: 'monthly',
    });

    expect(res.status).toBe(400);
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('is refused to a partner, a partner’s customer and a custom plan: their plan is not theirs to pay for', async () => {
    const partner = await Organization.create({
      razonSocial: 'Socio',
      rnc: '131000302',
      plan: 'partner',
    });
    const mine = await Organization.create({
      razonSocial: 'Cliente de socio',
      rnc: '900000001',
      plan: 'pro',
      partnerId: partner._id,
      externalRef: 'x',
    });
    for (const [id, fields] of [
      [partner._id, {}],
      [mine._id, {}],
      [customerId, { plan: 'custom' }],
    ] as const) {
      await Organization.collection.updateOne({ _id: id }, { $set: fields });
      const user = await dashboardUser(app, id, ['billing.subscription.manage']);

      const res = await user.post('/subscription/transfer', {
        plan: 'pro',
        billingInterval: 'monthly',
        acceptTerms: true,
      });

      expect(res.status).toBe(409);
    }
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('is refused to an Organization that is locked: it has to settle that first', async () => {
    await Organization.updateOne(
      { _id: customerId },
      { lock: { reason: 'operator', at: new Date(), by: 'ops@billingsoft.net' } },
    );

    const res = await choose();

    expect(res.status).toBe(409);
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('is refused when the plan has fewer users than the Organization has', async () => {
    const res = await customer.post('/subscription/transfer', {
      plan: 'essential',
      billingInterval: 'monthly',
      acceptTerms: true,
    });
    expect(res.status).toBe(201);

    // A second user does not fit Esencial.
    await Organization.updateOne({ _id: customerId }, { plan: 'pro' });
    await dashboardUser(app, customerId, ['billing.subscription.manage']);
    const refused = await customer.post('/subscription/transfer', {
      plan: 'essential',
      billingInterval: 'monthly',
      acceptTerms: true,
    });

    expect(refused.status).toBe(409);
  });

  it('ends the card subscription it had: a card must not go on charging it as well', async () => {
    await Organization.updateOne({ _id: customerId }, { $unset: { trialEndsAt: 1 } });
    const checkout = await customer.post('/subscription/payment-method/checkout', {
      acceptTerms: true,
    });
    expect(checkout.status).toBe(200);
    const mandate = await CollectionMandate.findOne({ organizationId: customerId });
    expect(mandate!.status).toBe('pending');

    const res = await choose();

    expect(res.status).toBe(201);
    expect(
      await CollectionMandate.countDocuments({
        organizationId: customerId,
        status: { $in: ['pending', 'active', 'past_due'] },
      }),
    ).toBe(0);
  });
});

describe('what the Organization sees of its charges', () => {
  it('shows the transfer it reported, waiting, and that transfers are offered', async () => {
    await choose();

    const res = await customer.get('/subscription/charges');

    const body = ownChargesResponseSchema.parse(res.body);
    expect(body.transferAvailable).toBe(true);
    expect(body.charges).toMatchObject([
      { total: 944, balance: 944, transfer: { status: 'pending' } },
    ]);
  });
});

describe('reporting a transfer for a charge', () => {
  /** A cycle’s charge the Organization has to pay, the way the run makes it. */
  async function owedCharge() {
    await choose();
    const request = await TransferRequest.findOne({ organizationId: customerId });
    await TransferRequest.deleteOne({ _id: request!._id });
    return String((await BillingCharge.findOne({ organizationId: customerId }))!._id);
  }

  it('asks an operator to confirm it, once', async () => {
    const id = await owedCharge();
    outbox.messages.length = 0;

    const first = await customer.post(`/subscription/charges/${id}/transfer`);
    const second = await customer.post(`/subscription/charges/${id}/transfer`);

    expect(first.status).toBe(201);
    expect(transferReportedResponseSchema.parse(first.body).transfer.status).toBe('pending');
    expect(second.status).toBe(409);
    expect(alerts()).toHaveLength(1);
    expect(
      await runWithTenant(customerId, () =>
        AuditEvent.countDocuments({ action: 'subscription.transfer_reported' }),
      ),
    ).toBe(1);
  });

  it('is for its own charges only, for ones to pay by transfer, and for ones still owing', async () => {
    const id = await owedCharge();
    const stranger = await Organization.create({
      razonSocial: 'Otro',
      rnc: '131000310',
      plan: 'pro',
    });
    const other = await dashboardUser(app, stranger._id, ['billing.subscription.manage']);
    const card = await BillingCharge.create({
      organizationId: customerId,
      number: 'COB-009999',
      kind: 'subscription',
      period: '2026-11',
      lines: [{ kind: 'plan', description: 'Plan', amount: 800 }],
      subtotal: 800,
      tax: 'exempt',
      itbis: 0,
      total: 800,
      balance: 800,
      status: 'open',
      dueDate: '2026-11-23',
      createdBy: 'test',
    });
    const paid = await BillingCharge.findById(id);
    await BillingCharge.updateOne({ _id: id }, { status: 'paid', balance: 0 });

    expect((await other.post(`/subscription/charges/${id}/transfer`)).status).toBe(404);
    expect((await customer.post(`/subscription/charges/${String(card._id)}/transfer`)).status).toBe(
      409,
    );
    expect((await customer.post(`/subscription/charges/${paid!.id}/transfer`)).status).toBe(409);
    expect((await customer.post('/subscription/charges/not-an-id/transfer')).status).toBe(404);
  });

  it('may be done again once an operator rejected the one before', async () => {
    const id = await owedCharge();
    await customer.post(`/subscription/charges/${id}/transfer`);
    const requestId = String((await TransferRequest.findOne({ chargeId: id }))!._id);
    await operator.post(`/billing/transfers/${requestId}/reject`, { reason: 'No llegó al banco.' });

    const again = await customer.post(`/subscription/charges/${id}/transfer`);

    expect(again.status).toBe(201);
    expect(await TransferRequest.countDocuments({ chargeId: id })).toBe(2);
  });
});

describe('an operator confirming transfers', () => {
  async function pending() {
    await choose();
    const request = (await TransferRequest.findOne({ organizationId: customerId }))!;
    return { id: String(request._id), chargeId: request.chargeId };
  }

  it('lists them with the Organization, the charge and the amount, oldest first, and counts them', async () => {
    await pending();

    const list = billingRequestsResponseSchema.parse(
      (await operator.get('/billing/requests')).body,
    );
    const overview = billingOverviewSchema.parse((await operator.get('/billing/overview')).body);

    expect(list.requests).toHaveLength(1);
    expect(list.requests[0]).toMatchObject({
      kind: 'transfer',
      organization: { razonSocial: 'Hotel Ejemplo, S.R.L.' },
      transfer: { amount: 944, charge: { number: 'COB-000001' } },
    });
    expect(overview.requests).toBe(1);
  });

  it('confirms it: the payment is recorded against the charge by transfer, with its reference', async () => {
    const { id, chargeId } = await pending();

    const res = await operator.post(`/billing/transfers/${id}/approve`, {
      reference: 'TRF-889123',
      notes: 'Banco Popular',
    });

    expect(res.status).toBe(200);
    const { payment, charge } = paymentResponseSchema.parse(res.body);
    expect(payment).toMatchObject({ amount: 944, method: 'transfer', reference: 'TRF-889123' });
    expect(charge).toMatchObject({ status: 'paid', balance: 0 });
    expect(await TransferRequest.findOne({ chargeId })).toMatchObject({
      status: 'approved',
      decidedBy: operator.email,
    });
    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.transfer_approved' })).toBe(
      1,
    );
    expect(
      billingRequestsResponseSchema.parse((await operator.get('/billing/requests')).body).requests,
    ).toEqual([]);
  });

  it('needs the reference, and answers a transfer once', async () => {
    const { id } = await pending();

    const missing = await operator.post(`/billing/transfers/${id}/approve`, {});
    await operator.post(`/billing/transfers/${id}/approve`, { reference: 'TRF-1' });
    const again = await operator.post(`/billing/transfers/${id}/approve`, { reference: 'TRF-1' });
    const rejected = await operator.post(`/billing/transfers/${id}/reject`, {
      reason: 'Tarde ya.',
    });
    const unknown = await operator.post(
      `/billing/transfers/${new Types.ObjectId().toString()}/approve`,
      {
        reference: 'TRF-2',
      },
    );

    expect([missing.status, again.status, rejected.status, unknown.status]).toEqual([
      400, 409, 409, 404,
    ]);
    expect(await BillingPayment.countDocuments()).toBe(1);
  });

  it('rejects it with the reason, tells the Organization, and leaves the charge owing', async () => {
    const { id, chargeId } = await pending();
    outbox.messages.length = 0;

    const res = await operator.post(`/billing/transfers/${id}/reject`, {
      reason: 'No encontramos RD$944 de su cuenta.',
    });

    expect(res.status).toBe(204);
    expect(await TransferRequest.findOne({ chargeId })).toMatchObject({
      status: 'rejected',
      reason: 'No encontramos RD$944 de su cuenta.',
    });
    expect(await BillingCharge.findById(chargeId)).toMatchObject({ status: 'open', balance: 944 });
    const email = outbox.messages.find((message) => message.to === 'hotel@example.com');
    expect(email!.subject).toBe('No pudimos confirmar su transferencia');
    expect(email!.text).toContain('No encontramos RD$944 de su cuenta.');
    const charges = ownChargesResponseSchema.parse(
      (await customer.get('/subscription/charges')).body,
    );
    expect(charges.charges[0]!.transfer).toMatchObject({
      status: 'rejected',
      reason: 'No encontramos RD$944 de su cuenta.',
    });
  });

  it('needs a reason to reject', async () => {
    const { id } = await pending();

    expect((await operator.post(`/billing/transfers/${id}/reject`, {})).status).toBe(400);
  });

  it('is settled by a payment recorded straight on the charge, which leaves nothing to confirm', async () => {
    const { chargeId } = await pending();

    await operator.post(`/billing/charges/${String(chargeId)}/payments`, {
      amount: 944,
      method: 'transfer',
      reference: 'TRF-77',
    });

    expect(await TransferRequest.findOne({ chargeId })).toMatchObject({ status: 'approved' });
  });

  it('is closed when the charge is cancelled: there is nothing to confirm', async () => {
    const { chargeId } = await pending();

    await operator.post(`/billing/charges/${String(chargeId)}/void`, { reason: 'Error de plan.' });

    expect(await TransferRequest.findOne({ chargeId })).toMatchObject({ status: 'rejected' });
    expect(
      billingRequestsResponseSchema.parse((await operator.get('/billing/requests')).body).requests,
    ).toEqual([]);
  });
});

describe('paying by card while on transfers', () => {
  it('is allowed: the card section no longer turns an Organization away because it pays by transfer', async () => {
    await choose();

    const res = await customer.get('/subscription/payment-method');

    expect(res.body).toMatchObject({ enabled: true, ineligible: null });
  });
});

describe('listing the Organizations in the console', () => {
  it('shows the transfer as how it pays', async () => {
    await choose();

    const res = await operator.get('/billing/organizations');

    const hotel = billingOrganizationListResponseSchema
      .parse(res.body)
      .items.find((item) => item.razonSocial === 'Hotel Ejemplo, S.R.L.');
    expect(hotel).toMatchObject({ manual: true, plan: 'pro' });
  });
});

describe('the run, after a customer chose a transfer', () => {
  it('does not charge its first cycle a second time', async () => {
    await choose();

    const run = await operator.post('/billing/charges/run');

    expect(run.status).toBe(200);
    expect(await BillingCharge.countDocuments({ organizationId: customerId })).toBe(1);
  });

  it('charges the next cycle a month later, which is how it goes on paying', async () => {
    await choose();
    clock.advance(31 * DAY);
    const later = await operatorClient(app, 'later@billingsoft.net');

    await later.post('/billing/charges/run');

    const charges = await BillingCharge.find({ organizationId: customerId }).sort({
      cycleIndex: 1,
    });
    expect(charges.map((charge) => [charge.cycleIndex, charge.cycleStart])).toEqual([
      [0, '2026-11-13'],
      [1, '2026-12-13'],
    ]);
  });
});
