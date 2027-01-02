import {
  checkoutQuoteResponseSchema,
  diagnosticsResponseSchema,
  eventLogResponseSchema,
  organizationDiagnosticSchema,
  cardSubscriptionsResponseSchema,
  collectionHealthSchema,
  ownChargesResponseSchema,
  packQuoteResponseSchema,
  priceChangeSchema,
  subscriptionResponseSchema,
  generateChargeResponseSchema,
  TERMS_VERSION,
  providerLinkResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestClock, TestOutbox } from '../../../test/app';
import { authorizeSequences, billingOrganization, billingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { FakeHandyPay } from '../../../test/fakeHandyPay';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import { BillingCharge } from '../billing/billingCharge.model';
import { BillingPayment } from '../billing/billingPayment.model';
import { BillingSettingsModel } from '../billing/billingSettings.model';
import { createIssuerResolver } from '../billing/issuer';
import { createPayments } from '../billing/payments.service';
import { currentPrices } from '../billing/planPrices';
import { createPriceChanges } from '../billing/priceChanges.service';
import { PriceChange } from '../billing/priceChange.model';
import { cardQuote } from './cardPricing';
import { CollectionMandate } from './collectionMandate.model';
import { PackOrder } from './packOrder.model';
import { TermsAcceptance } from '../subscriptions/termsAcceptance.model';
import { createCollections } from './collections.service';
import type { ProviderSubscription } from './provider';
import { ProviderEventModel } from './providerEvent.model';
import { signBody } from './signature';

useTestDatabase();

const ISSUER_RNC = '131000099';
const SECRET = 'whsec_integration_test_secret';
const TODAY = new Date('2026-11-13T15:00:00Z');
const NOTIFY = 'finanzas@billingsoft.test';

let app: Express;
let clock: TestClock;
let outbox: TestOutbox;
let operator: OperatorClient;
let provider: FakeHandyPay;
let customerId: Types.ObjectId;
let customer: DashboardUser;
let partnerId: Types.ObjectId;
let partnerUser: DashboardUser;
let chargeId: string;
let issuerId: Types.ObjectId;
let events = 0;

/** What HandyPay would deliver (Stripe-shaped objects), signed as it signs. */
const deliver = (
  type: string,
  object: Record<string, unknown>,
  id = `evt_${++events}`,
  secret = SECRET,
) => {
  const body = JSON.stringify({
    id,
    type,
    created: Math.floor(clock.now().getTime() / 1000),
    data: { object },
  });
  return request(app)
    .post('/integrations/handypay/webhook')
    .set('Content-Type', 'application/json')
    .set('x-handypay-signature', signBody(body, secret))
    .send(body);
};

const invoicePaid = (cents: number, extra: Record<string, unknown> = {}) => ({
  id: `in_${events + 1}`,
  subscription: 'sub_1',
  customer: 'cus_1',
  amount_paid: cents,
  currency: 'dop',
  payment_intent: `pi_${events + 1}`,
  ...extra,
});

/** What the Pro plan costs: its price and ITBIS. */
const PRO = cardQuote({ kind: 'plan', description: 'Plan Pro', amount: 870 }, 'itbis18');
const PRO_CENTS = Math.round(PRO.total * 100);

const DAY = 24 * 60 * 60_000;

const HOUR = 60 * 60_000;

const periodFrom = (currentPeriodStart: Date) => {
  const currentPeriodEnd = new Date(currentPeriodStart);
  currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() + 1);
  return { currentPeriodStart, currentPeriodEnd };
};

/** What HandyPay says of a subscription when it is asked. */
const hpSays = (change: Partial<ProviderSubscription>, id = 'sub_1') =>
  provider.subscriptions.set(id, { ...provider.subscriptions.get(id)!, ...change });

/** The day its next period begins: HandyPay calls it `active` and has yet to try the card. */
const nextPeriod = (id = 'sub_1') => {
  const { currentPeriodEnd } = provider.subscriptions.get(id)!;
  clock.advance(currentPeriodEnd!.getTime() - clock.now().getTime());
  hpSays(periodFrom(clock.now()), id);
};

/** The event HandyPay sends when a period begins, naming its invoice. */
const periodBegan = (invoice: string, status = 'active') =>
  deliver('customer.subscription.updated', {
    id: 'sub_1',
    status,
    currency: 'dop',
    latest_invoice: invoice,
    items: {
      data: [
        {
          quantity: 1,
          current_period_start:
            provider.subscriptions.get('sub_1')!.currentPeriodStart!.getTime() / 1000,
          price: { unit_amount: PRO_CENTS },
        },
      ],
    },
  });

/** Sessions do not outlast a month of the test clock: a fresh one after it moves. */
const relogin = async () => {
  customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
};

/** The Organization subscribes: ticks the box, is sent to HandyPay, and HandyPay knows the subscription. */
const subscribe = async (body: Record<string, unknown> = {}) => {
  const res = await customer.post('/subscription/payment-method/checkout', {
    acceptTerms: true,
    ...body,
  });
  expect(res.status).toBe(200);
  const input = provider.subscriptionCheckouts.at(-1)!;
  const subscriptionId = `sub_${provider.subscriptionCheckouts.length}`;
  provider.subscriptions.set(subscriptionId, {
    id: subscriptionId,
    status: 'active',
    cancelAtPeriodEnd: false,
    customerId: 'cus_1',
    amountCents: input.amountCents,
    ...periodFrom(clock.now()),
    metadata: input.metadata,
  });
  return { subscriptionId, input, mandateId: input.metadata.mandateId! };
};

const organization = () => Organization.findById(customerId).then((found) => found!);

const payments = () => BillingPayment.find({ organizationId: customerId }).sort({ createdAt: 1 });

/** A collections service of its own, for what only a job does (`sweep`, `dunning`). */
const collectionsJob = () => {
  const logger = pino({ level: 'silent' });
  const issuer = createIssuerResolver({ rnc: ISSUER_RNC, logger, now: clock.now });
  return createCollections({
    logger,
    now: clock.now,
    emailSender: outbox,
    appOrigin: 'http://app.test',
    provider,
    payments: createPayments({
      logger,
      now: clock.now,
      emailSender: outbox,
      appOrigin: 'http://app.test',
      issuer,
      invoicing: undefined as never,
    }),
    issuer,
  });
};

beforeEach(async () => {
  provider = new FakeHandyPay();
  const context = billingTestApp(
    { DGII_DIRECTORY_RNC: ISSUER_RNC, HANDYPAY_WEBHOOK_SECRET: SECRET },
    { collectionProvider: provider },
  );
  ({ app, clock, outbox } = context);
  clock.advance(TODAY.getTime() - clock.now().getTime());
  const issuer = await billingOrganization(context, ISSUER_RNC);
  issuerId = issuer.organizationId;
  await Organization.updateOne(
    { _id: issuer.organizationId },
    { ambiente: 'ecf', plan: 'partner' },
  );
  await authorizeSequences(issuer.admin);
  operator = await operatorClient(app);
  await BillingSettingsModel.create({ notifyEmail: NOTIFY, tax: 'itbis18' });

  const created = await Organization.create({
    razonSocial: 'Hotel Ejemplo, S.R.L.',
    rnc: '131000301',
    plan: 'pro',
    address: 'Calle El Conde 1',
    email: 'hotel@example.com',
    trialEndsAt: new Date('2026-11-25T12:00:00Z'),
  });
  customerId = created._id;
  customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);

  // A partner is charged a statement each month, in arrears: pay links are for charges like its.
  const partner = await Organization.create({
    razonSocial: 'Socio, S.R.L.',
    rnc: '131000302',
    plan: 'partner',
    email: 'socio@example.com',
  });
  partnerId = partner._id;
  partnerUser = await dashboardUser(app, partnerId, ['billing.subscription.manage']);
  await Organization.collection.updateOne(
    { _id: partnerId },
    {
      $set: {
        createdAt: new Date('2026-09-01T12:00:00Z'),
        'contract.startedAt': new Date('2026-09-01T12:00:00Z'),
      },
    },
  );
  const generated = await operator.post('/billing/charges/generate', {
    organizationId: String(partnerId),
  });
  chargeId = generateChargeResponseSchema.parse(generated.body).charge!.id;
  outbox.messages.length = 0;
  events = 0;
});

describe('the webhook', () => {
  it('refuses a delivery whose signature is not HandyPay’s, and keeps nothing of it', async () => {
    const forged = await deliver(
      'invoice.paid',
      invoicePaid(94_400),
      'evt_forged',
      'a_different_secret',
    );
    const unsigned = await request(app)
      .post('/integrations/handypay/webhook')
      .set('Content-Type', 'application/json')
      .send({ id: 'evt_unsigned', type: 'invoice.paid' });

    expect(forged.status).toBe(401);
    expect(unsigned.status).toBe(401);
    expect(await ProviderEventModel.countDocuments()).toBe(0);
    expect(await payments()).toHaveLength(0);
  });

  it('answers 400 to a signed body that is not an event', async () => {
    const body = JSON.stringify({ hello: 'world' });
    const res = await request(app)
      .post('/integrations/handypay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-handypay-signature', signBody(body, SECRET))
      .send(body);

    expect(res.status).toBe(400);
  });
});

describe('a HandyPay account shared with another product', () => {
  const event = (eventId: string) => ProviderEventModel.findOne({ eventId });
  const alerts = () => outbox.messages.filter((m) => m.to === NOTIFY);

  /** What another product's subscription looks like to HandyPay: real, but not tagged as ours. */
  const foreignSubscription = (metadata: Record<string, string> = {}) =>
    provider.subscriptions.set('sub_pilloto', {
      id: 'sub_pilloto',
      status: 'active',
      cancelAtPeriodEnd: false,
      customerId: 'cus_pilloto',
      metadata,
    });

  it('sets aside another product’s subscription events: no payment, no wait, no alert', async () => {
    foreignSubscription({ plan: 'pilloto_pro' });
    const before = await Organization.findById(customerId);

    for (const [type, object] of [
      ['invoice.paid', invoicePaid(PRO_CENTS, { subscription: 'sub_pilloto' })],
      ['invoice.payment_failed', { id: 'in_x', subscription: 'sub_pilloto' }],
      [
        'customer.subscription.updated',
        { id: 'sub_pilloto', status: 'canceled', metadata: { source: 'pilloto' } },
      ],
      [
        'checkout.session.completed',
        { id: 'cs_pilloto', mode: 'subscription', subscription: 'sub_pilloto' },
      ],
    ] as const) {
      expect((await deliver(type, object)).status).toBe(200);
    }

    const stored = await ProviderEventModel.find().sort({ receivedAt: 1 });
    expect(stored).toHaveLength(4);
    for (const item of stored) {
      expect(item).toMatchObject({ status: 'ignored', foreign: true });
      expect(item.problem).toMatch(/otro producto/);
    }
    expect(await payments()).toHaveLength(0);
    expect(await CollectionMandate.countDocuments()).toBe(0);
    expect((await Organization.findById(customerId))?.term).toEqual(before?.term);
    expect(alerts()).toHaveLength(0);
  });

  it('answers a payment of another product on a one-off checkout the same way', async () => {
    await deliver('checkout.session.completed', {
      id: 'cs_other',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: 5000,
      payment_intent: 'pi_other',
      metadata: { order_id: 'A-77' },
    });

    expect(await event('evt_1')).toMatchObject({ status: 'ignored', foreign: true });
    expect(await BillingPayment.countDocuments()).toBe(0);
    expect(alerts()).toHaveLength(0);
  });

  it('does not count its events as BillingSoft’s own flow in the diagnostics', async () => {
    foreignSubscription();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS, { subscription: 'sub_pilloto' }));

    const body = diagnosticsResponseSchema.parse(
      (await operator.get('/billing/collections/diagnostics')).body,
    );
    const ids = body.checks.map((item) => item.id);
    expect(ids).toContain('foreign_events');
    expect(body.checks.find((item) => item.id === 'foreign_events')).toMatchObject({
      severity: 'info',
    });
    expect(ids).not.toContain('stuck_events_failing');
    expect(body.checks.find((item) => item.id === 'stuck_events')?.severity).toBe('ok');
    // The only event is another product's: HandyPay has delivered nothing of BillingSoft's.
    expect(body.checks.find((item) => item.id === 'events_seen')?.severity).toBe('warn');
  });

  it('acts on what is tagged as BillingSoft’s even when its own database does not know it yet', async () => {
    const { mandateId } = await subscribe();
    provider.subscriptions.set('sub_1', {
      ...provider.subscriptions.get('sub_1')!,
      metadata: { source: 'billingsoft', organizationId: String(customerId), mandateId },
    });

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect(await event('evt_1')).toMatchObject({ status: 'processed' });
    expect(event('evt_1')).not.toMatchObject({ foreign: true });
    expect(await payments()).toHaveLength(1);
  });

  it('acts on a tag in the event itself without asking HandyPay', async () => {
    const { mandateId } = await subscribe();
    provider.unreachable = true;

    await deliver('customer.subscription.updated', {
      id: 'sub_1',
      status: 'active',
      metadata: { source: 'billingsoft', organizationId: String(customerId), mandateId },
    });

    // Tagged: not set aside, and not lost to an unreachable HandyPay either.
    expect((await event('evt_1'))?.foreign).toBeUndefined();
  });

  it('still recognises a subscription made before the tag, by what its own database holds', async () => {
    const { mandateId } = await subscribe();
    // Not tagged, as one created by an earlier release.
    provider.subscriptions.set('sub_1', {
      ...provider.subscriptions.get('sub_1')!,
      metadata: { organizationId: String(customerId), mandateId },
    });

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    expect(await event('evt_1')).toMatchObject({ status: 'processed' });
    expect(await payments()).toHaveLength(1);

    // Known now by its id: later events need no tag and no lookup.
    provider.unreachable = true;
    await deliver('customer.subscription.updated', { id: 'sub_1', status: 'active' });
    expect((await event('evt_2'))?.foreign).toBeUndefined();
  });

  it('knows its own pack and its own pay-link payments with no tag on them', async () => {
    const owed = (await BillingCharge.findById(chargeId))!.balance;
    await deliver('checkout.session.completed', {
      id: 'cs_old_link',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: Math.round(owed * 100),
      payment_intent: 'pi_old_link',
      metadata: { chargeId, organizationId: String(partnerId) },
    });

    expect(await event('evt_1')).toMatchObject({ status: 'processed' });
    expect(await BillingPayment.find({ chargeId })).toHaveLength(1);
  });

  it('tries again, and sets nothing aside, when HandyPay cannot be asked whose a subscription is', async () => {
    const { mandateId } = await subscribe();
    provider.unreachable = true;

    const res = await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect(res.status).toBe(200);
    const stuck = await event('evt_1');
    expect(stuck).toMatchObject({ status: 'failed', attempts: 1 });
    expect(stuck?.foreign).toBeUndefined();
    expect(stuck?.nextAttemptAt).toBeInstanceOf(Date);

    // HandyPay is back, and the subscription turns out to be ours.
    provider.unreachable = false;
    provider.subscriptions.set('sub_1', {
      id: 'sub_1',
      status: 'active',
      cancelAtPeriodEnd: false,
      ...periodFrom(clock.now()),
      metadata: { source: 'billingsoft', organizationId: String(customerId), mandateId },
    });
    clock.advance(60 * 60_000);
    await collectionsJob().sweep();

    expect(await event('evt_1')).toMatchObject({ status: 'processed' });
    expect(await payments()).toHaveLength(1);
  });

  it('leaves a subscription HandyPay does not know to wait, as before: it is not set aside', async () => {
    await deliver('invoice.paid', invoicePaid(PRO_CENTS, { subscription: 'sub_unknown' }));

    const waiting = await event('evt_1');
    expect(waiting).toMatchObject({ status: 'received' });
    expect(waiting?.foreign).toBeUndefined();
  });

  it('does not alert about a dispute or refund of another product’s payment', async () => {
    await deliver('charge.dispute.created', {
      id: 'dp_1',
      charge: 'ch_other',
      status: 'needs_response',
    });
    await deliver('charge.refunded', { id: 'ch_other', amount: 5000, amount_refunded: 5000 });

    expect(await event('evt_1')).toMatchObject({ status: 'ignored' });
    expect(await event('evt_2')).toMatchObject({ status: 'ignored' });
    expect(alerts()).toHaveLength(0);
  });

  it('still alerts about a dispute of one of its own payments', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS, { payment_intent: 'pi_mine' }));
    outbox.messages.length = 0;

    await deliver('charge.dispute.created', {
      id: 'dp_2',
      charge: 'ch_mine',
      payment_intent: 'pi_mine',
      status: 'needs_response',
    });

    expect(await event('evt_2')).toMatchObject({ status: 'processed' });
    expect(alerts().some((m) => /Disputa abierta/.test(m.subject))).toBe(true);
  });
});

describe('subscribing', () => {
  it('quotes the plan and ITBIS, and the day it renews', async () => {
    const res = await customer.get('/subscription/payment-method/quote');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      plan: 'pro',
      billingInterval: 'monthly',
      firstChargeOn: '2026-11-13',
      chargedNow: true,
      renewalDay: 13,
    });
    const quote = checkoutQuoteResponseSchema.parse(res.body).quote;
    expect(quote.total).toBe(PRO.total);
    expect(quote.lines.map((line) => line.kind)).toEqual(['plan']);
  });

  it('needs the terms accepted, and keeps who accepted them, when and from where', async () => {
    const refused = await customer.post('/subscription/payment-method/checkout', {});
    expect(refused.status).toBe(400);
    expect(provider.subscriptionCheckouts).toHaveLength(0);

    await subscribe();

    expect(await TermsAcceptance.findOne({ organizationId: customerId })).toMatchObject({
      version: TERMS_VERSION,
      context: 'subscribe',
    });
    expect((await organization()).acceptedTerms?.version).toBe(TERMS_VERSION);
  });

  it('sends the Organization to HandyPay to be charged now, the full price, then every month', async () => {
    const { input } = await subscribe();

    expect(input).toMatchObject({
      amountCents: PRO_CENTS,
      currency: 'dop',
      interval: 'month',
      metadata: { source: 'billingsoft', organizationId: String(customerId), kind: 'subscription' },
    });
    // Nothing is prorated and nothing waits: the card is charged when it is entered.
    expect(input.trialPeriodDays).toBeUndefined();
    expect(await CollectionMandate.findOne({ organizationId: customerId })).toMatchObject({
      status: 'pending',
      amount: PRO.total,
    });
  });

  it('keeps charging a subscription agreed with the card’s fee apart what its customer agreed', async () => {
    await subscribe();
    const lines = [
      { kind: 'plan', description: 'Plan Pro', amount: 800 },
      { kind: 'fee', description: 'Cargo por procesamiento de pago con tarjeta', amount: 66.45 },
    ];
    const total = 1022.41; // (800 + 66.45) with its ITBIS
    await CollectionMandate.updateOne(
      { organizationId: customerId },
      {
        $set: {
          amount: total,
          'snapshot.monthlyPrice': 800,
          'snapshot.lines': lines,
          'snapshot.subtotal': 866.45,
          'snapshot.itbis': 155.96,
          'snapshot.total': total,
        },
      },
    );

    await deliver('invoice.paid', invoicePaid(Math.round(total * 100)));

    const [payment] = await payments();
    expect(payment).toMatchObject({ amount: total, method: 'card' });
    const charge = await BillingCharge.findById(payment!.chargeId);
    expect(charge).toMatchObject({ status: 'paid', total });
    expect(charge!.lines.map((line) => line.kind)).toEqual(['plan', 'fee']);
  });

  it('starts the paid term the day it is paid, ends the trial, and issues the e-CF for what the card paid', async () => {
    await subscribe();

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    const [payment] = await payments();
    expect(payment).toMatchObject({ amount: PRO.total, method: 'card', source: 'handypay' });
    expect(payment!.ecf?.encf).toMatch(/^E31/);
    const charge = await BillingCharge.findById(payment!.chargeId);
    expect(charge).toMatchObject({ kind: 'subscription', status: 'paid', total: PRO.total });
    expect(charge!.lines.map((line) => line.kind)).toEqual(['plan']);
    expect(charge!.lines[0]!.description).toContain('del 13/11/2026 al 12/12/2026');

    const org = await organization();
    expect(org.trialEndsAt).toBeUndefined();
    expect(org.term).toMatchObject({ periodMonths: 1, periods: 1 });
    expect(org.term!.anchorAt.toISOString()).toBe('2026-11-13T04:00:00.000Z');
    expect(org.term!.paidThrough.toISOString()).toBe('2026-12-13T04:00:00.000Z');
    expect(await CollectionMandate.findOne({ organizationId: customerId })).toMatchObject({
      status: 'active',
      paidPeriods: 1,
    });
    expect(
      outbox.messages.some((m) => m.to === 'hotel@example.com' && /al día/.test(m.subject)),
    ).toBe(true);
  });

  it('does not depend on HandyPay’s events arriving in order: the invoice may come before the checkout’s', async () => {
    await subscribe();

    const res = await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect(res.status).toBe(200);
    expect(await ProviderEventModel.findOne({ eventId: 'evt_1' })).toMatchObject({
      status: 'processed',
    });
    expect(await CollectionMandate.findOne({ organizationId: customerId })).toMatchObject({
      status: 'active',
      hpSubscriptionId: 'sub_1',
    });
  });

  // What the sandbox really delivered for a subscription charged when the card was entered: a
  // checkout.session.completed carrying the invoice and the amount, and no invoice.paid.
  it('pays the first term from the checkout event alone, as HandyPay delivers it', async () => {
    const { subscriptionId } = await subscribe();

    const res = await deliver('checkout.session.completed', {
      id: 'cs_1',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'paid',
      amount_total: PRO_CENTS,
      currency: 'dop',
      invoice: 'in_first',
      payment_intent: null,
      metadata: { organizationId: String(customerId), kind: 'subscription' },
    });

    expect(res.status).toBe(200);
    const [payment] = await payments();
    expect(payment).toMatchObject({ amount: PRO.total, method: 'card', source: 'handypay' });
    expect(payment!.ecf?.encf).toMatch(/^E31/);
    expect((await organization()).term).toMatchObject({ periods: 1 });
    expect(await CollectionMandate.findOne({ organizationId: customerId })).toMatchObject({
      status: 'active',
      paidPeriods: 1,
    });

    // If HandyPay also reports that invoice as paid, it is the same payment.
    await deliver('invoice.paid', {
      id: 'in_first',
      subscription: subscriptionId,
      customer: 'cus_1',
      amount_paid: PRO_CENTS,
      currency: 'dop',
      payment_intent: 'pi_other',
    });
    expect(await payments()).toHaveLength(1);
    expect(await BillingCharge.countDocuments({ organizationId: customerId })).toBe(1);
    expect((await organization()).term).toMatchObject({ periods: 1 });
  });

  it('does not take a trial-style checkout (nothing charged yet) for a payment', async () => {
    const { subscriptionId } = await subscribe();

    await deliver('checkout.session.completed', {
      id: 'cs_1',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'no_payment_required',
      amount_total: 0,
      invoice: 'in_zero',
    });

    expect(await payments()).toHaveLength(0);
  });

  it('records a payment once, however many times it is delivered', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS), 'evt_same');
    await deliver('invoice.paid', invoicePaid(PRO_CENTS), 'evt_same');
    await deliver(
      'invoice.paid',
      invoicePaid(PRO_CENTS, { id: 'in_1', payment_intent: 'pi_1' }),
      'evt_other',
    );

    expect(await payments()).toHaveLength(1);
    expect((await organization()).term).toMatchObject({ periods: 1 });
    expect(await BillingCharge.countDocuments({ organizationId: customerId })).toBe(1);
  });

  // HandyPay calls the subscription `active` in its new period before it tries the card, and sends
  // no event when the card is charged.
  describe('a renewal, which HandyPay never says it charged', () => {
    const paidTerm = async () => {
      await subscribe();
      await deliver('invoice.paid', invoicePaid(PRO_CENTS));
      nextPeriod();
    };
    const mandate = () => CollectionMandate.findOne({ organizationId: customerId });

    it('is not recorded when the period begins, and is once it is still active six hours later', async () => {
      await paidTerm();
      expect((await periodBegan('in_renewal')).status).toBe(200);
      clock.advance(5 * HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      expect(await payments()).toHaveLength(1);

      clock.advance(HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 1 });

      const org = await organization();
      expect(org.term).toMatchObject({ periods: 2 });
      expect(org.term!.paidThrough.toISOString()).toBe('2027-01-13T04:00:00.000Z');
      const [, renewal] = await payments();
      expect(renewal).toMatchObject({ amount: PRO.total, provider: { invoiceRef: 'in_renewal' } });
      expect(renewal!.paidAt.toISOString()).toBe('2026-12-13T15:00:00.000Z');
    });

    it('is recorded, with its e-CF, by an event that arrives when the card has been charged', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      await periodBegan('in_renewal');

      const [, renewal] = await payments();
      expect(renewal!.ecf?.encf).toMatch(/^E31/);
      expect((await organization()).term).toMatchObject({ periods: 2 });
    });

    it('is recorded with no event at all, and once however often HandyPay is asked or tells it', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 1 });
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      await periodBegan('in_renewal');
      await deliver('invoice.paid', invoicePaid(PRO_CENTS, { id: 'in_renewal' }));

      expect(await payments()).toHaveLength(2);
      expect((await organization()).term).toMatchObject({ periods: 2 });

      nextPeriod();
      clock.advance(6 * HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 1 });
      expect((await organization()).term).toMatchObject({ periods: 3 });
    });

    it('asks HandyPay only about what is due', async () => {
      await subscribe();
      await deliver('invoice.paid', invoicePaid(PRO_CENTS));
      const asked = vi.spyOn(provider, 'getSubscription');
      clock.advance(10 * DAY);
      await collectionsJob().confirmRenewals();
      expect(asked).not.toHaveBeenCalled();
    });

    it('is not a payment when the card fails: the Organization is told at once, and it is recorded when the card recovers', async () => {
      await paidTerm();
      await periodBegan('in_renewal');
      outbox.messages.length = 0;
      clock.advance(2 * HOUR);
      hpSays({ status: 'past_due' });
      await periodBegan('in_renewal', 'past_due');

      expect(await mandate()).toMatchObject({ status: 'past_due', dunningStage: 1 });
      expect(outbox.messages.filter((m) => m.to === 'hotel@example.com')).toHaveLength(1);
      expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(0);
      clock.advance(10 * HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      expect(await payments()).toHaveLength(1);

      clock.advance(DAY);
      hpSays({ status: 'active' });
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 1 });
      expect(await mandate()).toMatchObject({ status: 'active', dunningStage: 0 });
      expect((await mandate())!.pastDueSince).toBeUndefined();
      const [, renewal] = await payments();
      expect(renewal!.paidAt.toISOString()).toBe(clock.now().toISOString());
      expect((await organization()).term!.paidThrough.toISOString()).toBe(
        '2027-01-13T04:00:00.000Z',
      );
    });

    it('notices a card that failed when the event never came', async () => {
      await paidTerm();
      hpSays({ status: 'past_due' });
      clock.advance(6 * HOUR);
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      expect(await mandate()).toMatchObject({ status: 'past_due', dunningStage: 1 });
    });

    it('tells the operators when HandyPay later says the card of a recorded term failed', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      await collectionsJob().confirmRenewals();
      outbox.messages.length = 0;

      hpSays({ status: 'past_due' });
      await periodBegan('in_renewal', 'past_due');

      const alerts = outbox.messages.filter((m) => m.to === NOTIFY);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.subject).toContain('no cobró una renovación ya registrada');
    });

    it('is never recorded again after its payment is reversed', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      await collectionsJob().confirmRenewals();
      const [, renewal] = await payments();
      operator = await operatorClient(app, 'ops-later@billingsoft.net');
      const res = await operator.post(`/billing/payments/${String(renewal!._id)}/reverse`, {
        reason: 'La tarjeta no se cobró',
      });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);

      // As it stands when it has not been asked since: the job asks again.
      await CollectionMandate.updateOne({}, { $unset: { nextChargeAt: 1 } });
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      expect(await payments()).toHaveLength(2);
      expect(await BillingCharge.countDocuments({ organizationId: customerId })).toBe(2);
    });

    it('recognises a term recorded under another name, and only asks once when it is next charged', async () => {
      await subscribe();
      await deliver('invoice.paid', invoicePaid(PRO_CENTS));
      await BillingCharge.updateOne(
        { organizationId: customerId },
        { $set: { externalKey: 'hp:in_1' } },
      );
      await CollectionMandate.updateOne({}, { $unset: { nextChargeAt: 1 } });
      clock.advance(DAY);

      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      expect(await payments()).toHaveLength(1);
      expect((await mandate())!.nextChargeAt!.toISOString()).toBe('2026-12-13T15:00:00.000Z');
    });

    it('keeps an amount that is not the agreed one out of the books, and says so once', async () => {
      await paidTerm();
      hpSays({ amountCents: PRO_CENTS + 100 });
      outbox.messages.length = 0;
      clock.advance(6 * HOUR);
      await collectionsJob().confirmRenewals();
      await collectionsJob().confirmRenewals();

      expect(await payments()).toHaveLength(1);
      expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(1);
    });

    it('leaves it for the next hour when HandyPay cannot be asked', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      provider.unreachable = true;
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 0 });
      provider.unreachable = false;
      expect(await collectionsJob().confirmRenewals()).toEqual({ recorded: 1 });
    });

    it('refuses to cancel, stop the card or subscribe again while the card is charged', async () => {
      await paidTerm();
      clock.advance(HOUR);
      await relogin();
      const attempts = [
        customer.post('/subscription/cancel', {}),
        customer.delete('/subscription/payment-method'),
        customer.post('/subscription/payment-method/checkout', { acceptTerms: true }),
      ];
      for (const attempt of attempts) {
        const res = await attempt;
        expect(res.status).toBe(409);
        expect(JSON.stringify(res.body)).toContain('La renovación se está cobrando');
      }
      expect(provider.canceled).toEqual([]);
      expect(await mandate()).toMatchObject({ status: 'active' });

      clock.advance(5 * HOUR);
      await collectionsJob().confirmRenewals();
      expect((await customer.post('/subscription/cancel', {})).status).toBeLessThan(300);
      expect((await organization()).term).toMatchObject({ periods: 2 });
    });

    it('records a charge already made before it is cancelled, though the job has not run', async () => {
      await paidTerm();
      clock.advance(6 * HOUR);
      await relogin();

      expect((await customer.post('/subscription/cancel')).status).toBe(204);

      expect(await payments()).toHaveLength(2);
      const { term } = await organization();
      expect(term).toMatchObject({ periods: 2 });
      expect(term!.canceledAt).toBeInstanceOf(Date);
      expect(await mandate()).toMatchObject({ status: 'canceled' });
    });

    it('does not let an operator make the plan free while its card is charged, and changes nothing', async () => {
      await paidTerm();
      operator = await operatorClient(app, 'ops-later@billingsoft.net');
      const free = { discount: { kind: 'percent', value: 100 } };
      const change = () => operator.patch(`/organizations/${String(customerId)}`, free);

      expect((await change()).status).toBe(409);
      expect((await organization()).discount).toBeUndefined();

      clock.advance(6 * HOUR);
      await collectionsJob().confirmRenewals();
      expect((await change()).status).toBe(200);
      expect(provider.canceled).toContain('sub_1');
    });

    it('tells the operators when a new plan is confirmed while the old one’s renewal is charged', async () => {
      await subscribe();
      await deliver('invoice.paid', invoicePaid(PRO_CENTS));
      clock.advance(29 * DAY);
      await relogin();
      const { subscriptionId, input } = await subscribe({ plan: 'max' });
      nextPeriod();
      hpSays(periodFrom(clock.now()), subscriptionId);
      outbox.messages.length = 0;

      await deliver('checkout.session.completed', {
        id: 'cs_2',
        mode: 'subscription',
        subscription: subscriptionId,
        payment_status: 'paid',
        amount_total: input.amountCents,
        currency: 'dop',
        invoice: 'in_max',
        payment_intent: null,
      });

      expect((await organization()).plan).toBe('max');
      const alerts = outbox.messages.filter((m) => m.to === NOTIFY);
      expect(alerts.map((m) => m.subject)).toEqual([
        expect.stringContaining('Se cobró una renovación y un plan nuevo a la vez'),
      ]);
    });

    it('does not bring back a subscription that was cancelled when HandyPay says it still runs', async () => {
      await subscribe();
      await deliver('invoice.paid', invoicePaid(PRO_CENTS));
      await customer.post('/subscription/cancel', {});
      hpSays({ cancelAtPeriodEnd: true });
      await periodBegan('in_1');
      expect(await mandate()).toMatchObject({ status: 'canceled' });
    });

    it('is shown as being processed, and as failed only when the card fails', async () => {
      await paidTerm();
      await relogin();
      const shown = async () =>
        subscriptionResponseSchema.parse((await customer.get('/subscription')).body).subscription;
      expect(await shown()).toMatchObject({ status: 'grace', renewing: true });

      hpSays({ status: 'past_due' });
      await periodBegan('in_renewal', 'past_due');
      expect((await shown()).renewing).toBeUndefined();
    });
  });

  it('renews on the same day: each month HandyPay charges, the term is extended from its anniversary', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    nextPeriod();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    const org = await organization();
    expect(org.term).toMatchObject({ periods: 2 });
    expect(org.term!.anchorAt.toISOString()).toBe('2026-11-13T04:00:00.000Z');
    expect(org.term!.paidThrough.toISOString()).toBe('2027-01-13T04:00:00.000Z');
    expect(await payments()).toHaveLength(2);
  });

  it('keeps what does not match what was agreed, and tells whoever the settings name', async () => {
    await subscribe();

    await deliver('invoice.paid', invoicePaid(PRO_CENTS + 100));

    expect(await payments()).toHaveLength(0);
    expect((await organization()).term).toBeUndefined();
    expect(await ProviderEventModel.findOne({ eventId: 'evt_1' })).toMatchObject({
      status: 'unmatched',
    });
    expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(1);
  });

  it('lets an operator mark an event nobody can apply as reviewed: it stops being a problem', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS + 100)); // the wrong amount: unmatched
    const stuck = await ProviderEventModel.findOne({ eventId: 'evt_1' });
    expect((await collectionsJob().health()).problems).toContain(
      '1 evento(s) de HandyPay necesitan revisión.',
    );

    const res = await operator.post(`/billing/collections/events/${String(stuck!._id)}/review`, {});

    expect(res.status).toBe(204);
    expect(await ProviderEventModel.findById(stuck!._id)).toMatchObject({ status: 'ignored' });
    expect(
      (await collectionsJob().health()).problems.some((problem) =>
        /necesitan revisión/.test(problem),
      ),
    ).toBe(false);
    // Only what needs a person can be reviewed, and once.
    expect(
      (await operator.post(`/billing/collections/events/${String(stuck!._id)}/review`, {})).status,
    ).toBe(404);
  });

  it('waits for a subscription it does not know yet, and gives up after three days', async () => {
    await deliver('invoice.paid', invoicePaid(PRO_CENTS, { subscription: 'sub_unknown' }));
    expect(await ProviderEventModel.findOne({ eventId: 'evt_1' })).toMatchObject({
      status: 'received',
    });

    clock.advance(3 * DAY + 1000);
    await collectionsJob().sweep();

    expect(await ProviderEventModel.findOne({ eventId: 'evt_1' })).toMatchObject({
      status: 'unmatched',
    });
  });

  it('does not trust a subscription that is another Organization’s', async () => {
    const { mandateId } = await subscribe();
    provider.subscriptions.set('sub_1', {
      id: 'sub_1',
      status: 'active',
      cancelAtPeriodEnd: false,
      metadata: { organizationId: String(new Types.ObjectId()), mandateId },
    });

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect(await payments()).toHaveLength(0);
  });

  it('is not offered to an Organization BillingSoft does not charge by card', async () => {
    const res = await partnerUser.post('/subscription/payment-method/checkout', {
      acceptTerms: true,
    });

    expect(res.status).toBe(409);
    expect(provider.subscriptionCheckouts).toHaveLength(0);
  });

  it('answers that HandyPay is not reachable, and keeps nothing half made', async () => {
    provider.unreachable = true;

    const res = await customer.post('/subscription/payment-method/checkout', { acceptTerms: true });

    expect(res.status).toBe(502);
    expect(await CollectionMandate.countDocuments()).toBe(0);
  });
});

describe('changing plan', () => {
  const paid = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    clock.advance(10 * DAY);
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
  };

  it('is a new subscription charged in full from today, with its cycle starting today', async () => {
    await paid();
    const max = cardQuote({ kind: 'plan', description: 'Plan Max', amount: 1610 }, 'itbis18');

    const { input, subscriptionId } = await subscribe({ plan: 'max' });
    expect(input.amountCents).toBe(Math.round(max.total * 100));
    expect(input.trialPeriodDays).toBeUndefined();
    await deliver(
      'invoice.paid',
      invoicePaid(Math.round(max.total * 100), { subscription: subscriptionId }),
    );

    const org = await organization();
    expect(org.plan).toBe('max');
    expect(org.term).toMatchObject({ periods: 1 });
    expect(org.term!.anchorAt.toISOString()).toBe('2026-11-23T04:00:00.000Z');
    // The old subscription stops renewing once the new one is confirmed.
    await deliver('checkout.session.completed', {
      id: 'cs_2',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'paid',
    });
    expect(provider.canceled).toContain('sub_1');
  });

  it('is refused while the plan has fewer users than are active', async () => {
    await paid();
    for (let i = 0; i < 3; i++) await dashboardUser(app, customerId, []);

    const res = await customer.post('/subscription/payment-method/checkout', {
      acceptTerms: true,
      plan: 'essential',
    });

    expect(res.status).toBe(409);
  });
});

describe('an Organization whose plan costs nothing', () => {
  const status = async () => {
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
    const res = await customer.get('/subscription');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return subscriptionResponseSchema.parse(res.body).subscription;
  };
  const grant = (discount: object | null) =>
    operator.patch(`/organizations/${String(customerId)}`, { discount });
  const quote = (query: string) => customer.get(`/subscription/payment-method/quote?${query}`);

  it('has its card subscription ended when a discount makes the plan free, and is never locked after', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect((await grant({ kind: 'percent', value: 100 })).status).toBe(200);

    expect(provider.canceled).toContain('sub_1');
    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'canceled',
    });
    clock.advance(90 * DAY);
    expect(await status()).toMatchObject({ status: 'active' });
  });

  it('keeps its card subscription when the discount still leaves something to pay', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect((await grant({ kind: 'percent', value: 50 })).status).toBe(200);

    expect(provider.canceled).toHaveLength(0);
  });

  it('is refused a payment, saying there is nothing to pay', async () => {
    await grant({ kind: 'percent', value: 100 });
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);

    const res = await quote('plan=pro&billingInterval=monthly');

    expect(res.status).toBe(409);
    expect((res.body as { error: { message: string } }).error.message).toBe(
      'Su plan no tiene costo: no hay nada que pagar.',
    );
  });

  it('is given 3 days to pay when its discount stops covering the plan, then is locked', async () => {
    await Organization.updateOne({ _id: customerId }, { $unset: { trialEndsAt: 1 } });
    await grant({ kind: 'percent', value: 100 });
    expect(await status()).toMatchObject({ status: 'active' });

    await grant({ kind: 'percent', value: 50 });

    // 13 November: until the end of the 15th (16 November, midnight Dominican time).
    expect(await status()).toMatchObject({
      status: 'grace',
      graceEndsAt: '2026-11-16T04:00:00.000Z',
    });
    clock.advance(2 * DAY);
    expect(await status()).toMatchObject({ status: 'grace' });
    clock.advance(DAY);
    expect(await status()).toMatchObject({ status: 'locked', lockedReason: 'payment_required' });
  });

  it('is not given days when the discount was never free, or changes from one amount to another', async () => {
    await grant({ kind: 'percent', value: 20 });
    await grant({ kind: 'percent', value: 10 });

    expect((await organization()).paymentGraceUntil).toBeUndefined();
  });
});

describe('the price an Organization is charged', () => {
  const quoteOf = async (query: string) => {
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
    const res = await customer.get(`/subscription/payment-method/quote?${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as { quote: { lines: { kind: string; amount: number }[] } }).quote;
  };
  const planLine = (quote: { lines: { kind: string; amount: number }[] }) =>
    quote.lines.find((line) => line.kind === 'plan')!.amount;

  beforeEach(async () => {
    await Organization.updateOne(
      { _id: customerId },
      { contract: { monthlyPrice: 800, startedAt: new Date('2026-10-01T04:00:00Z') } },
    );
    expect((await operator.put('/billing/plans/pro', { monthlyPrice: 900 })).status).toBe(200);
  });

  it('is the one it contracted, for the plan and interval it has, whatever the price list says now', async () => {
    expect(planLine(await quoteOf('plan=pro&billingInterval=monthly'))).toBe(800);
  });

  it('is the price list’s for another interval or another plan: that is a new contract', async () => {
    expect(planLine(await quoteOf('plan=pro&billingInterval=annual'))).toBe(9720);
    expect(planLine(await quoteOf('plan=max&billingInterval=monthly'))).toBe(1610);
  });

  it('can still be paid when the contract is above what the list charges now and a discount equals the list price', async () => {
    await Organization.updateOne({ _id: customerId }, { $unset: { trialEndsAt: 1 } });
    await Organization.updateOne(
      { _id: customerId },
      {
        contract: { monthlyPrice: 1000, startedAt: new Date('2026-10-01T04:00:00Z') },
        discount: { kind: 'amount', value: 900 },
      },
    );

    expect(planLine(await quoteOf('plan=pro&billingInterval=monthly'))).toBe(100);
    expect(await status()).toMatchObject({ status: 'locked', lockedReason: 'payment_required' });
  });

  const status = async () =>
    subscriptionResponseSchema.parse((await customer.get('/subscription')).body).subscription;
});

describe('an Organization that pays by transfer subscribing by card', () => {
  it('leaves the transfers: the card is charged, the charge it had yet to pay is cancelled, and what locked it is lifted', async () => {
    // It was paying by transfer, and did not pay: its charge is overdue and it is locked for it.
    const owed = await BillingCharge.create({
      organizationId: customerId,
      number: 'COB-000900',
      kind: 'monthly',
      period: '2026-10',
      lines: [{ kind: 'plan', description: 'Plan', amount: 800 }],
      subtotal: 800,
      tax: 'exempt',
      itbis: 0,
      total: 800,
      balance: 800,
      status: 'open',
      dueDate: '2026-11-01',
      createdBy: 'test',
    });
    await Organization.updateOne(
      { _id: customerId },
      { billing: { manual: true }, lock: { reason: 'overdue', at: new Date() } },
    );
    expect((await customer.get('/subscription/payment-method')).body).toMatchObject({
      enabled: true,
      ineligible: null,
    });

    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    const org = await organization();
    expect(org.billing?.manual).toBeUndefined();
    expect(org.lock).toBeUndefined();
    expect(org.term).toMatchObject({ periods: 1 });
    expect(await BillingCharge.findById(owed._id)).toMatchObject({
      status: 'void',
      isCurrent: false,
      voidReason: 'Pasó a pagar con tarjeta.',
    });
  });
});

describe('buying transactions', () => {
  const subscribed = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
  };
  // The Pro plan: 1,000 transactions for RD$870, so one more costs 870 × 3 ÷ 1,000.
  const pack = (quantity: number) =>
    cardQuote(
      { kind: 'pack', description: 'Pack', amount: Math.round(quantity * 2.61 * 100) / 100 },
      'itbis18',
    );

  it('quotes the price of one transaction, ITBIS and the total', async () => {
    await subscribed();

    const res = await customer.get('/subscription/packs/quote?quantity=100');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ quantity: 100, unitPrice: 2.61 });
    expect(packQuoteResponseSchema.parse(res.body).quote.total).toBe(pack(100).total);
  });

  it('sets a smallest purchase', async () => {
    await subscribed();

    expect((await customer.get('/subscription/packs/quote?quantity=5')).status).toBe(400);
    expect(
      (await customer.post('/subscription/packs', { quantity: 5, acceptTerms: true })).status,
    ).toBe(400);
  });

  it('is for an Organization that has paid, not one still on its trial', async () => {
    const res = await customer.get('/subscription/packs/quote?quantity=100');

    expect(res.status).toBe(409);
  });

  it('grants the transactions when the payment arrives, once, and leaves no debt if it never does', async () => {
    await subscribed();
    const res = await customer.post('/subscription/packs', { quantity: 100, acceptTerms: true });
    expect(res.status).toBe(200);
    const checkout = provider.paymentCheckouts.at(-1)!;
    expect(checkout.amountCents).toBe(Math.round(pack(100).total * 100));
    expect(checkout.metadata.source).toBe('billingsoft');
    expect(await BillingCharge.countDocuments({ kind: 'pack' })).toBe(0);
    expect((await organization()).packBalance).toBe(0);

    // The page it comes back to names the purchase, and can ask whether it was credited.
    const returnTo = new URL(checkout.successUrl);
    expect(returnTo.searchParams.get('transacciones')).toBe('ok');
    const orderId = returnTo.searchParams.get('orden')!;
    expect((await customer.get(`/subscription/packs/${orderId}`)).body).toEqual({
      status: 'pending',
      quantity: 100,
    });
    expect((await customer.get('/subscription/packs/not-an-order')).status).toBe(404);

    const paidEvent = {
      id: 'cs_pack',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: checkout.amountCents,
      payment_intent: 'pi_pack',
      metadata: checkout.metadata,
    };
    await deliver('checkout.session.completed', paidEvent, 'evt_pack');
    await deliver('checkout.session.completed', paidEvent, 'evt_pack');
    await deliver('checkout.session.completed', paidEvent, 'evt_pack_again');

    expect((await organization()).packBalance).toBe(100);
    expect((await customer.get(`/subscription/packs/${orderId}`)).body).toEqual({
      status: 'paid',
      quantity: 100,
    });
    const charge = await BillingCharge.findOne({ kind: 'pack' });
    expect(charge).toMatchObject({
      status: 'paid',
      total: pack(100).total,
      pack: { transactions: 100 },
    });
    expect(charge!.lines.map((line) => line.kind)).toEqual(['pack']);
    expect(await PackOrder.findOne()).toMatchObject({ status: 'paid' });
    expect(await payments()).toHaveLength(2); // the subscription's and the pack's
    expect(outbox.messages.some((m) => /adicionales están listas/.test(m.subject))).toBe(true);
  });

  it('takes the transactions back when HandyPay refunds the payment', async () => {
    await subscribed();
    await customer.post('/subscription/packs', { quantity: 100, acceptTerms: true });
    const checkout = provider.paymentCheckouts.at(-1)!;
    await deliver('checkout.session.completed', {
      id: 'cs_pack',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: checkout.amountCents,
      payment_intent: 'pi_pack',
      metadata: checkout.metadata,
    });
    expect((await organization()).packBalance).toBe(100);

    await deliver('charge.refunded', {
      id: 'ch_pack',
      payment_intent: 'pi_pack',
      amount: checkout.amountCents,
      amount_refunded: checkout.amountCents,
    });

    expect((await organization()).packBalance).toBe(0);
  });

  it('keeps a payment that is not what the purchase was', async () => {
    await subscribed();
    await customer.post('/subscription/packs', { quantity: 100, acceptTerms: true });
    const checkout = provider.paymentCheckouts.at(-1)!;

    await deliver('checkout.session.completed', {
      id: 'cs_pack',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: checkout.amountCents - 500,
      payment_intent: 'pi_pack',
      metadata: checkout.metadata,
    });

    expect((await organization()).packBalance).toBe(0);
  });
});

describe('a renewal that cannot be charged', () => {
  const subscribed = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
  };

  it('is past due, tells the Organization once how to fix it and until when it can still issue, and reminds it later', async () => {
    await subscribed();
    clock.advance(30 * DAY);
    outbox.messages.length = 0;

    await deliver('invoice.payment_failed', { id: 'in_f', subscription: 'sub_1' });
    await deliver('invoice.payment_failed', { id: 'in_f2', subscription: 'sub_1' });

    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'past_due',
      dunningStage: 1,
    });
    const toOrganization = () => outbox.messages.filter((m) => m.to === 'hotel@example.com');
    expect(toOrganization()).toHaveLength(1);
    expect(toOrganization()[0]!.text).toContain('https://pay.test/portal/sub_1');
    expect(toOrganization()[0]!.text).toContain('antes del 16/12/2026');

    clock.advance(3 * DAY + 1000);
    await collectionsJob().dunning();
    await collectionsJob().dunning();
    expect(toOrganization()).toHaveLength(2);

    clock.advance(4 * DAY);
    await collectionsJob().dunning();
    expect(toOrganization()).toHaveLength(3);
    expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(1);
  });

  it('is active again, and its term extended, once the renewal is paid', async () => {
    await subscribed();
    nextPeriod();
    await deliver('invoice.payment_failed', { id: 'in_f', subscription: 'sub_1' });

    clock.advance(2 * DAY);
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'active',
      dunningStage: 0,
    });
    // Paid late, it still ends where the cycle says: the anniversary does not move.
    expect((await organization()).term!.paidThrough.toISOString()).toBe('2027-01-13T04:00:00.000Z');
  });

  it('starts a new cycle from the day it pays when it paid so late the old one would still be behind', async () => {
    await subscribed();
    clock.advance(75 * DAY);
    hpSays(periodFrom(clock.now()));

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    const term = (await organization()).term!;
    expect(term.periods).toBe(1);
    expect(term.anchorAt.toISOString()).toBe('2027-01-27T04:00:00.000Z');
  });

  it('finds an event the server stored but died before applying, through the job', async () => {
    await subscribe();
    await ProviderEventModel.create({
      eventId: 'evt_orphan',
      type: 'invoice.paid',
      payload: {
        id: 'evt_orphan',
        type: 'invoice.paid',
        created: Math.floor(TODAY.getTime() / 1000),
        data: { object: invoicePaid(PRO_CENTS) },
      },
      receivedAt: clock.now(),
      nextAttemptAt: new Date(clock.now().getTime() + 2 * 60_000),
    });
    await collectionsJob().sweep();
    expect(await BillingPayment.countDocuments()).toBe(0); // not yet due

    clock.advance(3 * 60_000);
    await collectionsJob().sweep();

    expect(await BillingPayment.countDocuments()).toBe(1);
  });
});

describe('stopping the automatic charge', () => {
  const mail = () => outbox.messages.filter((m) => m.to === 'hotel@example.com');

  /** Subscribed and paid on 13 Nov: the term runs through 12 Dec. */
  const paid = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    outbox.messages.length = 0;
  };

  const status = async () => {
    // Sessions do not outlast a month of the test clock: a fresh one each time.
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
    const res = await customer.get('/subscription');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return subscriptionResponseSchema.parse(res.body).subscription;
  };

  const renewalCharges = () =>
    BillingCharge.find({ organizationId: customerId, kind: 'subscription', status: 'open' });

  it('takes the card off at HandyPay and keeps the subscription: the term runs, nothing is cancelled', async () => {
    await paid();

    const res = await customer.delete('/subscription/payment-method');

    expect(res.status).toBe(204);
    expect(provider.canceled).toContain('sub_1');
    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'canceled',
    });
    const term = (await organization()).term!;
    expect(term.paidThrough.toISOString()).toBe('2026-12-13T04:00:00.000Z');
    expect(term.canceledAt).toBeUndefined();
    // Told what happens next, with the date.
    expect(JSON.stringify(mail())).toContain('12/12/2026');
  });

  it('asks for the renewal with a payment link ahead of the end, once, and extends the term when it is paid', async () => {
    await paid();
    await customer.delete('/subscription/payment-method');
    const job = collectionsJob();

    // Too early: the term ends in a month.
    expect(await job.renewals()).toEqual({ sent: 0 });

    clock.advance(24 * DAY);
    outbox.messages.length = 0;
    expect(await job.renewals()).toEqual({ sent: 1 });
    expect(await job.renewals()).toEqual({ sent: 0 });
    expect(mail()).toHaveLength(1);
    expect(JSON.stringify(mail())).toContain('https://pay.test/');

    const [renewal] = await renewalCharges();
    expect(renewal).toMatchObject({
      kind: 'subscription',
      status: 'open',
      total: PRO.total,
      term: { plan: 'pro', billingInterval: 'monthly' },
      dueDate: '2026-12-13',
    });
    expect(provider.paymentCheckouts.at(-1)).toMatchObject({
      amountCents: PRO_CENTS,
      metadata: { chargeId: String(renewal!._id), organizationId: String(customerId) },
    });

    const arrives = (event: string) =>
      deliver(
        'checkout.session.completed',
        {
          id: `cs_${event}`,
          mode: 'payment',
          payment_status: 'paid',
          amount_total: PRO_CENTS,
          payment_intent: 'pi_renewal',
          metadata: { chargeId: String(renewal!._id), organizationId: String(customerId) },
        },
        event,
      );
    await arrives('evt_renewal');
    await arrives('evt_renewal_again');

    // Paid once: the term is one more month, and the charge is paid and fulfilled.
    expect(await payments()).toHaveLength(2);
    expect((await organization()).term).toMatchObject({
      periods: 2,
      paidThrough: new Date('2027-01-13T04:00:00.000Z'),
    });
    expect(await BillingCharge.findById(renewal!._id)).toMatchObject({ status: 'paid' });
    expect(await renewalCharges()).toHaveLength(0);
    expect(await status()).toMatchObject({ status: 'active' });
  });

  it('reminds again at the end and during the grace, and stops when the grace is over', async () => {
    await paid();
    await customer.delete('/subscription/payment-method');
    const job = collectionsJob();

    clock.advance(24 * DAY);
    expect(await job.renewals()).toEqual({ sent: 1 });
    clock.advance(4 * DAY);
    expect(await job.renewals()).toEqual({ sent: 1 }); // the last two days
    clock.advance(2 * DAY);
    expect(await status()).toMatchObject({ status: 'grace' });
    expect(await job.renewals()).toEqual({ sent: 1 }); // the term ended, the grace runs
    expect(await job.renewals()).toEqual({ sent: 0 });
    clock.advance(5 * DAY);
    expect(await status()).toMatchObject({ status: 'locked', lockedReason: 'payment_required' });
    expect(await job.renewals()).toEqual({ sent: 0 });
    // One charge for the term, however many reminders.
    expect(await renewalCharges()).toHaveLength(1);
  });

  it('does not ask for a renewal while a card charges it, or after it cancelled', async () => {
    await paid();
    const job = collectionsJob();
    clock.advance(25 * DAY);
    expect(await job.renewals()).toEqual({ sent: 0 });

    await customer.post('/subscription/cancel');
    expect(await job.renewals()).toEqual({ sent: 0 });
  });

  it('is replaced by the card when the Organization puts one on again', async () => {
    await paid();
    await customer.delete('/subscription/payment-method');
    clock.advance(25 * DAY);
    await collectionsJob().renewals();
    expect(await renewalCharges()).toHaveLength(1);

    await relogin();
    const { subscriptionId } = await subscribe();
    // Sessions are numbered as they are made: the first checkout, the renewal's link, this one.
    await deliver('checkout.session.completed', {
      id: 'cs_3',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'paid',
    });

    expect(await renewalCharges()).toHaveLength(0);
    expect(await BillingCharge.countDocuments({ status: 'void', kind: 'subscription' })).toBe(1);
  });
});

describe('cancelling the subscription', () => {
  const mail = () => outbox.messages.filter((m) => m.to === 'hotel@example.com');

  const paid = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    outbox.messages.length = 0;
  };

  const status = async () => {
    customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
    const res = await customer.get('/subscription');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return subscriptionResponseSchema.parse(res.body).subscription;
  };

  it('cancels at HandyPay and in BillingSoft, tells it until when, and the paid term keeps running', async () => {
    await paid();

    const res = await customer.post('/subscription/cancel');

    expect(res.status).toBe(204);
    expect(provider.canceled).toContain('sub_1');
    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'canceled',
    });
    const term = (await organization()).term!;
    expect(term.paidThrough.toISOString()).toBe('2026-12-13T04:00:00.000Z');
    expect(term.canceledAt).toBeInstanceOf(Date);
    expect(mail()).toHaveLength(1);
    expect(JSON.stringify(mail())).toContain('12/12/2026');
    const shown = await status();
    expect(shown.status).toBe('active');
    expect(shown.term?.canceledAt).toBeDefined();
    expect(provider.canceled).toHaveLength(1);
  });

  it('keeps what was paid to the last day, refunds nothing, then stops with no grace', async () => {
    await paid();
    await customer.post('/subscription/cancel');

    // Today and the day before the term ends: working, with its transactions.
    expect(await status()).toMatchObject({ status: 'active' });
    clock.advance(29 * DAY);
    expect(await status()).toMatchObject({ status: 'active' });
    expect(await payments()).toHaveLength(1);
    expect((await payments())[0]).toMatchObject({ status: 'recorded' });

    // The day it ends: blocked at once, and told why. No grace days.
    clock.advance(DAY);
    expect(await status()).toMatchObject({ status: 'locked', lockedReason: 'canceled' });
  });

  it('works without a card too, and retires the renewal it was asked for', async () => {
    await paid();
    await customer.delete('/subscription/payment-method');
    clock.advance(25 * DAY);
    await collectionsJob().renewals();
    expect(await BillingCharge.countDocuments({ kind: 'subscription', status: 'open' })).toBe(1);

    await relogin();
    expect((await customer.post('/subscription/cancel')).status).toBe(204);

    expect((await organization()).term!.canceledAt).toBeDefined();
    expect(await BillingCharge.countDocuments({ kind: 'subscription', status: 'open' })).toBe(0);
    expect(await BillingCharge.countDocuments({ kind: 'subscription', status: 'void' })).toBe(1);
    // Cancelling twice is refused, and says why.
    expect((await customer.post('/subscription/cancel')).status).toBe(409);
  });

  it('has nothing to cancel before it has paid', async () => {
    expect((await customer.post('/subscription/cancel')).status).toBe(409);
  });

  it('can be taken back while the paid term runs, and not after', async () => {
    await paid();
    await customer.post('/subscription/cancel');

    expect((await customer.post('/subscription/resume')).status).toBe(204);
    expect((await organization()).term!.canceledAt).toBeUndefined();
    expect(await status()).toMatchObject({ status: 'active' });
    // Not cancelled any more: nothing to resume.
    expect((await customer.post('/subscription/resume')).status).toBe(409);

    // Resumed without a card: its renewal is asked for with a link.
    clock.advance(25 * DAY);
    expect(await collectionsJob().renewals()).toEqual({ sent: 1 });

    await relogin();
    await customer.post('/subscription/cancel');
    clock.advance(10 * DAY);
    await relogin();
    expect((await customer.post('/subscription/resume')).status).toBe(409);
  });

  it('is renewing again once it subscribes again: the cancellation no longer stands', async () => {
    await paid();
    await customer.post('/subscription/cancel');
    expect((await organization()).term!.canceledAt).toBeDefined();

    const { subscriptionId } = await subscribe();
    await deliver('checkout.session.completed', {
      id: 'cs_2',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'paid',
    });

    expect((await organization()).term!.canceledAt).toBeUndefined();
  });
});

describe('a refund of a subscription', () => {
  it('reverses the payment, with its credit note, and ends the term it paid for', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    await deliver('charge.refunded', {
      id: 'ch_1',
      payment_intent: 'pi_1',
      amount: PRO_CENTS,
      amount_refunded: PRO_CENTS,
    });

    const [payment] = await payments();
    expect(payment).toMatchObject({ status: 'reversed' });
    expect(payment!.reversal?.creditNote?.encf).toMatch(/^E34/);
    expect((await organization()).term!.paidThrough.getTime()).toBeLessThanOrEqual(
      clock.now().getTime(),
    );
    // The charge only existed because it was paid: refunded, it stays on record as refunded and
    // owes nothing; it is not "to pay" again, and it does not disappear.
    expect(await BillingCharge.findById(payment!.chargeId)).toMatchObject({
      status: 'refunded',
      balance: 0,
    });
    const listed = ownChargesResponseSchema.parse(
      (await customer.get('/subscription/charges')).body,
    );
    expect(listed.charges.find((charge) => charge.kind === 'subscription')).toMatchObject({
      status: 'refunded',
      balance: 0,
      overdue: false,
    });
  });

  it('takes back a refunded pack and cancels its charge, instead of leaving an invoice to pay', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    await customer.post('/subscription/packs', { quantity: 100, acceptTerms: true });
    const checkout = provider.paymentCheckouts.at(-1)!;
    await deliver('checkout.session.completed', {
      id: 'cs_pack',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: checkout.amountCents,
      payment_intent: 'pi_pack',
      metadata: checkout.metadata,
    });
    expect((await organization()).packBalance).toBe(100);

    // The refund names the payment intent, as HandyPay's real charge.refunded does for a pack.
    await deliver('charge.refunded', {
      id: 'ch_pack',
      payment_intent: 'pi_pack',
      invoice: null,
      amount: checkout.amountCents,
      amount_refunded: checkout.amountCents,
    });

    expect((await organization()).packBalance).toBe(0);
    expect(await BillingCharge.findOne({ kind: 'pack' })).toMatchObject({
      status: 'refunded',
      balance: 0,
    });
    // It cannot be paid, and nothing makes it payable again.
    const charge = await BillingCharge.findOne({ kind: 'pack' });
    expect((await customer.post(`/subscription/charges/${String(charge!._id)}/pay`)).status).toBe(
      409,
    );
  });

  it('does the same when an operator reverses a card payment in the console', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    const [payment] = await payments();

    const res = await operator.post(`/billing/payments/${String(payment!._id)}/reverse`, {
      reason: 'Reembolso hecho por soporte de HandyPay',
    });

    expect(res.status).toBe(200);
    expect((await organization()).term!.paidThrough.getTime()).toBeLessThanOrEqual(
      clock.now().getTime(),
    );
    expect(await BillingCharge.findById(payment!.chargeId)).toMatchObject({ status: 'refunded' });
  });

  it('leaves a partial refund to a person: it is not a reversal', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));

    await deliver('charge.refunded', {
      id: 'ch_1',
      payment_intent: 'pi_1',
      amount: PRO_CENTS,
      amount_refunded: 10_000,
    });

    expect((await payments())[0]).toMatchObject({ status: 'recorded' });
    expect(await ProviderEventModel.findOne({ eventId: 'evt_2' })).toMatchObject({
      status: 'unmatched',
    });
  });
});

describe('paying one charge with a link', () => {
  const balance = async () => (await BillingCharge.findById(chargeId))!.balance;

  /** Delivers the payment HandyPay would report for the link `partnerUser` was just sent to. */
  const payTheLink = async (amountCents?: number) => {
    const [checkout] = provider.paymentCheckouts.slice(-1);
    await deliver('checkout.session.completed', {
      id: 'cs_9',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: amountCents ?? checkout!.amountCents,
      payment_intent: 'pi_link',
      metadata: checkout!.metadata,
    });
  };

  /** Delivers the payment of a link sent when the card's fee was charged on top of the balance. */
  const payALinkWithFee = async (owed: number, amountCents = Math.round(owed * 100) + 11_800) =>
    deliver('checkout.session.completed', {
      id: 'cs_9',
      mode: 'payment',
      payment_status: 'paid',
      amount_total: amountCents,
      payment_intent: 'pi_link',
      metadata: {
        source: 'billingsoft',
        kind: 'charge',
        chargeId,
        organizationId: String(partnerId),
        cardFeeNetCents: '10000',
        cardFeeGrossCents: '11800',
      },
    });

  it('sends the Organization to HandyPay for what it owes, and records the charge as paid', async () => {
    const owed = await balance();
    const res = await partnerUser.post(`/subscription/charges/${chargeId}/pay`);

    expect(res.status).toBe(200);
    expect(providerLinkResponseSchema.parse(res.body).url).toMatch(/^https:\/\/pay\.test\/cs_/);
    const [checkout] = provider.paymentCheckouts;
    expect(checkout).toMatchObject({
      amountCents: Math.round(owed * 100),
      currency: 'dop',
      metadata: { source: 'billingsoft', chargeId, organizationId: String(partnerId) },
    });

    await payTheLink();

    const recorded = await BillingPayment.find({ chargeId });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      provider: { paymentRef: 'pi_link' },
      method: 'card',
      amount: owed,
    });
    expect(recorded[0]!.cardFee).toBeUndefined();
    expect(await BillingCharge.findById(chargeId)).toMatchObject({
      status: 'paid',
      paidAmount: owed,
      total: owed,
    });
    const document = await runWithTenant(issuerId, () =>
      EcfDocument.findById(recorded[0]!.ecf!.documentId).lean(),
    );
    expect(document!.xml).toContain(`<MontoTotal>${owed.toFixed(2)}</MontoTotal>`);
  });

  it('takes the payment of a link that carried the card’s fee: the charge is paid and the e-CF names the fee', async () => {
    const owed = await balance();
    await payALinkWithFee(owed);

    const [payment] = await BillingPayment.find({ chargeId });
    expect(payment!.amount).toBeCloseTo(owed + 118, 2);
    expect(payment!.cardFee).toMatchObject({ net: 100, gross: 118 });
    expect(await BillingCharge.findById(chargeId)).toMatchObject({
      status: 'paid',
      paidAmount: owed,
      total: owed,
    });
    const document = await runWithTenant(issuerId, () =>
      EcfDocument.findById(payment!.ecf!.documentId).lean(),
    );
    expect(document!.xml).toContain('Cargo por procesamiento de pago con tarjeta');
    expect(document!.xml).toContain(`<MontoTotal>${(owed + 118).toFixed(2)}</MontoTotal>`);
  });

  it('puts the fee a payment carried back with it when it is refunded: the charge owes only its balance again', async () => {
    const owed = await balance();
    await payALinkWithFee(owed);
    const [payment] = await BillingPayment.find({ chargeId });

    await operator.post(`/billing/payments/${payment!.id}/reverse`, { reason: 'Reembolso' });

    expect(await BillingCharge.findById(chargeId)).toMatchObject({
      paidAmount: 0,
      balance: owed,
    });
  });

  it('leaves what does not match its link for an operator: more than the balance and the fee it carried', async () => {
    await payALinkWithFee(await balance(), 100_000_000);

    expect(await BillingPayment.find({ chargeId })).toHaveLength(0);
    expect(await ProviderEventModel.findOne({ eventId: 'evt_1' })).toMatchObject({
      status: 'unmatched',
    });
  });

  it('is only for the Organization’s own charge', async () => {
    expect((await customer.post(`/subscription/charges/${chargeId}/pay`)).status).toBe(404);
    expect(provider.paymentCheckouts).toHaveLength(0);
  });

  it('lets an operator email the link, and says it was sent', async () => {
    const res = await operator.post(`/billing/charges/${chargeId}/pay-link`, { email: true });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ emailed: true });
    expect(outbox.messages.at(-1)).toMatchObject({ to: 'socio@example.com' });
    expect(outbox.messages.at(-1)!.text).toContain('https://pay.test/cs_');
  });

  it('refuses a paid or voided charge', async () => {
    await BillingCharge.updateOne({ _id: chargeId }, { $set: { status: 'paid', balance: 0 } });

    expect((await partnerUser.post(`/subscription/charges/${chargeId}/pay`)).status).toBe(409);
  });
});

const changeOf = (res: { body: unknown }) =>
  z.object({ change: priceChangeSchema }).parse(res.body).change;

describe('a price change', () => {
  const PRICES = {
    essential: 500,
    pro: 900,
    max: 1600,
    business: 4500,
    scale: 10_000,
    partner: 1600,
  };
  const NEW_PRO = cardQuote({ kind: 'plan', description: 'Plan Pro', amount: 900 }, 'itbis18');
  const NEW_CENTS = Math.round(NEW_PRO.total * 100);

  const priceChangesJob = () =>
    createPriceChanges({
      logger: pino({ level: 'silent' }),
      now: clock.now,
      emailSender: outbox,
      appOrigin: 'http://app.test',
      stopRenewal: (id, by) => collectionsJob().cancel(id, by),
    });

  const subscribed = async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    outbox.messages.length = 0;
  };
  const schedule = (effectiveOn = '2026-12-20') =>
    operator.post('/billing/price-changes', { effectiveOn, prices: PRICES });
  const notice = async () =>
    subscriptionResponseSchema.parse((await customer.get('/subscription')).body).subscription
      .priceChange;

  it('needs at least thirty days’ notice, and prices that are not the current ones', async () => {
    expect((await schedule('2026-12-12')).status).toBe(400);
    const same = await operator.post('/billing/price-changes', {
      effectiveOn: '2026-12-20',
      prices: await currentPrices(),
    });
    expect(same.status).toBe(400);
    expect(await PriceChange.countDocuments()).toBe(0);
  });

  it('tells each subscribed Organization what it will pay and from when, and what it has to do', async () => {
    await subscribed();

    const res = await schedule();

    expect(res.status).toBe(201);
    expect(changeOf(res)).toMatchObject({ status: 'scheduled', affected: 1, authorized: 0 });
    const email = outbox.messages.find((m) => m.to === 'hotel@example.com')!;
    expect(email.subject).toContain('Cambia el precio');
    expect(email.text).toContain('20/12/2026');
    expect(email.text).toContain('no se renovará');
    expect(await notice()).toEqual({
      id: expect.any(String) as string,
      effectiveOn: '2026-12-20',
      currentTotal: PRO.total,
      newTotal: NEW_PRO.total,
      authorized: false,
    });
  });

  it('allows one change at a time', async () => {
    await schedule();

    expect((await schedule('2026-12-25')).status).toBe(409);
  });

  it('is confirmed with a new subscription that begins when the term ends: nothing is charged today', async () => {
    await subscribed();
    await schedule();

    const quote = await customer.get('/subscription/payment-method/quote?priceChange=true');
    expect(quote.body).toMatchObject({
      firstChargeOn: '2026-12-13',
      chargedNow: false,
      renewalDay: 13,
      priceChange: { effectiveOn: '2026-12-20' },
    });
    expect(checkoutQuoteResponseSchema.parse(quote.body).quote.total).toBe(NEW_PRO.total);

    const { input, subscriptionId } = await subscribe({ priceChange: true });
    expect(input).toMatchObject({ amountCents: NEW_CENTS, trialPeriodDays: 30 });
    await deliver('checkout.session.completed', {
      id: 'cs_2',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'no_payment_required',
    });

    // The old subscription stops renewing; the notice says there is nothing left to do.
    expect(provider.canceled).toContain('sub_1');
    expect((await notice())!.authorized).toBe(true);
    expect(
      (await TermsAcceptance.find({ organizationId: customerId })).map((a) => a.context),
    ).toContain('price_change');

    // On the day the term ends HandyPay charges the new price, and the term is extended from it.
    clock.advance(30 * DAY);
    await deliver('invoice.paid', invoicePaid(NEW_CENTS, { subscription: subscriptionId }));
    const org = await organization();
    expect(org.term).toMatchObject({ periods: 2 });
    expect(org.term!.paidThrough.toISOString()).toBe('2027-01-13T04:00:00.000Z');
    expect(
      (await BillingCharge.find({ organizationId: customerId }).sort({ createdAt: 1 }))[1],
    ).toMatchObject({ total: NEW_PRO.total });
  });

  it('reminds those who have not confirmed a week before, once', async () => {
    await subscribed();
    await schedule();
    outbox.messages.length = 0; // the announcement

    clock.advance(10 * DAY); // 23 November: 27 days to go
    await priceChangesJob().run();
    expect(outbox.messages).toHaveLength(0);

    clock.advance(21 * DAY); // 14 December: 6 days to go
    expect(await priceChangesJob().run()).toMatchObject({ reminded: 1 });
    expect(await priceChangesJob().run()).toMatchObject({ reminded: 0 });
    expect(outbox.messages.filter((m) => /Recuerde/.test(m.subject))).toHaveLength(1);
  });

  it('takes effect on its day: the price list changes, and what was not confirmed stops renewing', async () => {
    await subscribed();
    await schedule();
    clock.advance(37 * DAY); // 20 December

    const result = await priceChangesJob().run();

    expect(result.applied).toBe(true);
    expect((await currentPrices()).pro).toBe(900);
    expect(provider.canceled).toContain('sub_1');
    expect(await CollectionMandate.findOne({ hpSubscriptionId: 'sub_1' })).toMatchObject({
      status: 'canceled',
    });
    expect(outbox.messages.some((m) => /no se renovará/.test(m.subject))).toBe(true);
    expect(await PriceChange.findOne()).toMatchObject({ status: 'applied' });
    // The term it paid for keeps running: it is not cut off.
    expect((await organization()).term!.paidThrough.toISOString()).toBe('2026-12-13T04:00:00.000Z');
  });

  it('leaves alone whoever confirmed the new price', async () => {
    await subscribed();
    await schedule();
    const { subscriptionId } = await subscribe({ priceChange: true });
    await deliver('checkout.session.completed', {
      id: 'cs_2',
      mode: 'subscription',
      subscription: subscriptionId,
      customer: 'cus_1',
      payment_status: 'no_payment_required',
    });
    provider.canceled.length = 0;
    clock.advance(37 * DAY);

    await priceChangesJob().run();

    expect(provider.canceled).toEqual([]);
    expect(await CollectionMandate.findOne({ hpSubscriptionId: subscriptionId })).toMatchObject({
      status: 'active',
    });
  });

  it('can be canceled before it takes effect', async () => {
    await subscribed();
    const scheduled = changeOf(await schedule());

    const res = await operator.delete(`/billing/price-changes/${scheduled.id}`);

    expect(res.status).toBe(200);
    expect(await notice()).toBeNull();
    clock.advance(37 * DAY);
    expect((await priceChangesJob().run()).applied).toBe(false);
    expect((await currentPrices()).pro).toBe(870);
  });

  it('is not shown to an Organization that has not paid: it subscribes at the new price', async () => {
    await schedule();

    expect(await notice()).toBeNull();
  });
});

describe('the daily check', () => {
  it('goes by the working webhook, not an old one HandyPay switched off beside it', async () => {
    // A URL that stopped answering (a closed tunnel) is deactivated after ten failures; the
    // endpoint registered since is the one that says whether events arrive.
    provider.endpoints.unshift({
      id: 'we_old',
      url: 'https://old-tunnel.example/integrations/handypay/webhook',
      isActive: false,
      consecutiveFailures: 10,
    });

    const health = await collectionsJob().health();

    expect(health.problems).toEqual([]);
    expect(health.webhook).toMatchObject({ registered: true, active: true });
  });

  it('still says so when every endpoint of BillingSoft’s is switched off', async () => {
    provider.endpoints[0]!.isActive = false;

    const health = await collectionsJob().health();

    expect(health.problems.join(' ')).toMatch(/fue desactivado/);
  });

  it('says nothing when HandyPay is healthy', async () => {
    const health = await collectionsJob().healthCheck();

    expect(health).toMatchObject({ enabled: true, problems: [] });
    expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(0);
  });

  it('tells whoever the settings name when the webhook was deactivated or payouts are off', async () => {
    provider.endpoints[0]!.isActive = false;
    provider.account.payoutsEnabled = false;

    const health = await collectionsJob().healthCheck();

    expect(health.problems).toHaveLength(2);
    expect(outbox.messages.filter((m) => m.to === NOTIFY)).toHaveLength(1);
    expect(
      collectionHealthSchema.parse((await operator.get('/billing/collections/health')).body)
        .problems,
    ).toHaveLength(2);
  });
});

describe('the console’s diagnostics', () => {
  const checkOf = async (id: string) => {
    const res = await operator.get('/billing/collections/diagnostics');
    expect(res.status).toBe(200);
    return diagnosticsResponseSchema.parse(res.body).checks.find((item) => item.id === id)!;
  };

  it('says the setup is fine when it is, and which part is not when it is not', async () => {
    expect((await checkOf('webhook')).severity).toBe('ok');
    expect((await checkOf('account')).severity).toBe('ok');
    expect((await checkOf('issuer')).severity).toBe('ok');
    provider.account.chargesEnabled = false;
    expect((await checkOf('account')).severity).toBe('fail');
  });

  it('finds a subscription that never came back, and one whose renewal was never told', async () => {
    await subscribe();
    // Stored timestamps come from the real clock, not the test's.
    await CollectionMandate.collection.updateOne(
      { organizationId: customerId },
      { $set: { createdAt: new Date(clock.now().getTime() - 2 * 60 * 60_000) } },
    );
    const pending = await checkOf('pending_mandates');
    expect(pending.severity).toBe('warn');
    expect(pending.organizations?.[0]?.name).toBe('Hotel Ejemplo, S.R.L.');

    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    expect((await checkOf('pending_mandates')).severity).toBe('ok');
    expect((await checkOf('missed_renewals')).severity).toBe('ok');
    // Its term ended more than a day ago and nothing renewed it.
    await Organization.collection.updateOne(
      { _id: customerId },
      { $set: { 'term.paidThrough': new Date(clock.now().getTime() - 33 * HOUR) } },
    );
    const missed = await checkOf('missed_renewals');
    expect(missed.severity).toBe('fail');
    expect(missed.organizations?.[0]?.name).toBe('Hotel Ejemplo, S.R.L.');
  });

  it('finds a payment that has no e-CF', async () => {
    await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    expect((await checkOf('ecf_pending')).severity).toBe('ok');
    await BillingPayment.collection.updateOne(
      { organizationId: customerId },
      {
        $unset: { ecf: 1 },
        $set: {
          ecfError: 'DGII rechazó el comprobante',
          createdAt: new Date(clock.now().getTime() - 20 * 60_000),
        },
      },
    );
    const waiting = await checkOf('ecf_pending');
    expect(waiting.severity).toBe('fail');
    expect(waiting.detail).toContain('DGII rechazó el comprobante');
  });

  it('logs every delivery with what it said and what BillingSoft made of it, and nothing personal', async () => {
    const { subscriptionId } = await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    await deliver('customer.subscription.updated', {
      id: subscriptionId,
      status: 'active',
      customer: { id: 'cus_1', email: 'hotel@example.com', name: 'Persona Real' },
      metadata: { organizationId: String(customerId) },
    });

    const res = await operator.get('/billing/collections/events/log');
    const log = eventLogResponseSchema.parse(res.body);
    const paid = log.items.find((item) => item.type === 'invoice.paid')!;
    expect(paid.summary).toContain('Pago de');
    expect(paid.result).toMatchObject({ paymentStatus: 'recorded' });
    expect(paid.result?.ecf).toMatch(/^E31/);
    expect(paid.result?.charge).toMatch(/^COB-/);
    expect(paid.organization?.name).toBe('Hotel Ejemplo, S.R.L.');
    expect(log.types).toContain('customer.subscription.updated');
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('hotel@example.com');
    expect(serialized).not.toContain('Persona Real');

    const onlyOrganization = eventLogResponseSchema.parse(
      (await operator.get(`/billing/collections/events/log?organization=${String(customerId)}`))
        .body,
    );
    expect(onlyOrganization.items.length).toBeGreaterThan(0);
    const otherPartner = eventLogResponseSchema.parse(
      (await operator.get(`/billing/collections/events/log?organization=${String(partnerId)}`))
        .body,
    );
    expect(otherPartner.items).toHaveLength(0);
    const failed = eventLogResponseSchema.parse(
      (await operator.get('/billing/collections/events/log?status=failed')).body,
    );
    expect(failed.items).toHaveLength(0);
  });

  it('lists who keeps a card, and compares an Organization with what HandyPay says of it', async () => {
    const { subscriptionId } = await subscribe();
    await deliver('invoice.paid', invoicePaid(PRO_CENTS));
    const list = cardSubscriptionsResponseSchema.parse(
      (await operator.get('/billing/collections/subscriptions')).body,
    );
    expect(list.items[0]).toMatchObject({ name: 'Hotel Ejemplo, S.R.L.', status: 'active' });

    const found = async () =>
      organizationDiagnosticSchema.parse(
        (await operator.get(`/billing/collections/organizations/${String(customerId)}`)).body,
      );
    const agreeing = await found();
    expect(agreeing.handypay.subscription?.id).toBe(subscriptionId);
    expect(agreeing.billingsoft.charges[0]).toMatchObject({ kind: 'subscription', status: 'paid' });
    expect(agreeing.billingsoft.charges[0]!.payment?.ecf).toMatch(/^E31/);
    expect(agreeing.findings.filter((item) => item.severity === 'fail')).toHaveLength(0);

    provider.subscriptions.set(subscriptionId, {
      ...provider.subscriptions.get(subscriptionId)!,
      status: 'past_due',
      amountCents: PRO_CENTS + 500,
    });
    const drifting = await found();
    expect(drifting.findings.map((item) => item.id)).toEqual(
      expect.arrayContaining(['status', 'amount']),
    );

    provider.subscriptions.delete(subscriptionId);
    const gone = await found();
    expect(gone.handypay.error).toBeTruthy();
    expect(gone.findings.some((item) => item.id === 'handypay_unreachable')).toBe(true);
  });

  it('is for operators only, and an unknown Organization is not found', async () => {
    expect(
      (await request(app).get('/api/platform/billing/collections/diagnostics')).status,
    ).toBeGreaterThanOrEqual(401);
    expect(
      (await operator.get(`/billing/collections/organizations/${String(new Types.ObjectId())}`))
        .status,
    ).toBe(404);
  });
});
