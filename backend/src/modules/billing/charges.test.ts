import {
  chargeDetailResponseSchema,
  chargeListResponseSchema,
  generateChargeResponseSchema,
  runBillingResponseSchema,
  type PlanId,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestClock, type TestOutbox } from '../../../test/app';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createRole, createUser } from '../../../test/fixtures';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { productionTemplate, seedTransactions } from '../../../test/usage';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { BillingCharge } from './billingCharge.model';
import { setPlanPrice } from './planPrices';

useTestDatabase();

const ISSUER_RNC = '131000099';

let app: Express;
let outbox: TestOutbox;
let clock: TestClock;
let operator: OperatorClient;
let rncs = 0;

/** 13 November 2026, 11:00 in Santo Domingo: October is closed, November is not. */
const TODAY = new Date('2026-11-13T15:00:00Z');

beforeEach(async () => {
  rncs = 0;
  ({ app, outbox, clock } = buildTestApp({}, { DGII_DIRECTORY_RNC: ISSUER_RNC }));
  clock.advance(TODAY.getTime() - clock.now().getTime());
  operator = await operatorClient(app);
});

/** Moves back the day an Organization began: the tests live in November 2026, whatever today is. */
async function backdate(id: Types.ObjectId, createdAt: string, contractStartedAt = createdAt) {
  await Organization.collection.updateOne(
    { _id: id },
    { $set: { createdAt: new Date(createdAt), 'contract.startedAt': new Date(contractStartedAt) } },
  );
}

/**
 * An Organization BillingSoft charges (or not), that began on `startedAt` (and `createdAt`, when it
 * is told another day).
 */
async function organization(
  plan: PlanId,
  { createdAt, ...fields }: Record<string, unknown> = {},
  startedAt = '2026-09-01T12:00:00Z',
) {
  const created = await Organization.create({
    razonSocial: `Hotel ${++rncs}`,
    rnc: String(131000100 + rncs),
    plan,
    address: 'Calle 1',
    email: `hotel${rncs}@example.com`,
    ...fields,
  });
  const began = (createdAt as string | undefined) ?? startedAt;
  if (created.contract) await backdate(created._id, began, startedAt);
  else
    await Organization.collection.updateOne(
      { _id: created._id },
      { $set: { createdAt: new Date(began) } },
    );
  return created._id;
}

/** A customer of `partner`, which began on `startedAt`. */
async function customerOf(
  partner: Types.ObjectId,
  plan: PlanId,
  fields: Record<string, unknown> = {},
  startedAt = '2026-09-01T12:00:00Z',
) {
  const created = await Organization.create({
    razonSocial: `Cliente ${plan}`,
    rnc: String(900000000 + ++rncs),
    plan,
    address: 'Calle 2',
    partnerId: partner,
    externalRef: `t${rncs}`,
    ...fields,
  });
  await backdate(created._id, startedAt);
  return created._id;
}

const generate = (id: Types.ObjectId, period = '2026-10') =>
  operator.post('/billing/charges/generate', { organizationId: String(id), period });

const created = async (id: Types.ObjectId, period = '2026-10') => {
  const res = await generate(id, period);
  expect(res.status).toBe(201);
  return generateChargeResponseSchema.parse(res.body).charge!;
};

describe('a monthly charge', () => {
  it('is the plan with its ITBIS, due in the days the settings give, and emailed to the Organization', async () => {
    const id = await organization('pro');

    const charge = await created(id);

    expect(charge).toMatchObject({
      number: 'COB-000001',
      period: '2026-10',
      subtotal: 800,
      tax: 'itbis18',
      itbis: 144,
      total: 944,
      paidAmount: 0,
      balance: 944,
      status: 'open',
      overdue: false,
      dueDate: '2026-11-23',
      createdBy: `platform:${String(operator.operatorId)}`,
    });
    expect(charge.lines).toEqual([
      {
        kind: 'plan',
        description: 'Suscripción BillingSoft — plan Pro (octubre 2026)',
        amount: 800,
      },
    ]);
    expect(outbox.messages).toHaveLength(1);
    expect(outbox.messages[0]).toMatchObject({
      to: 'hotel1@example.com',
      subject: 'Cobro COB-000001 — octubre 2026',
    });
    expect(outbox.messages[0]!.text).toContain('Total a pagar');
  });

  it('charges the price the Organization contracted, not today’s list price', async () => {
    const id = await organization('pro');
    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', TODAY);

    expect((await created(id)).subtotal).toBe(800);
  });

  it('charges the first month by the day the plan began, that day included', async () => {
    // Began 16 October: 16 of its 31 days.
    const id = await organization('pro', {}, '2026-10-16T14:00:00Z');

    const charge = await created(id);

    expect(charge.lines[0]).toMatchObject({ amount: 412.88, proration: 0.5161 });
    expect(charge.lines[0]!.description).toContain('proporcional 52%');
  });

  it('takes the discount off the plan: a percentage, or pesos by the share of the month', async () => {
    const percent = await organization('pro', { discount: { kind: 'percent', value: 25 } });
    const pesos = await organization(
      'pro',
      { discount: { kind: 'amount', value: 100 } },
      '2026-10-16T14:00:00Z',
    );

    const a = await created(percent);
    const b = await created(pesos);

    expect(a.lines[0]).toMatchObject({
      amount: 600,
      discount: { kind: 'percent', value: 25, amount: 200 },
    });
    expect(a.lines[0]!.description).toContain('descuento 25%');
    // 100 × 16/31 = 51.61 off 412.88.
    expect(b.lines[0]).toMatchObject({
      amount: 361.27,
      discount: { kind: 'amount', amount: 51.61 },
    });
  });

  it('adds a line for the transactions beyond the plan’s, at the contracted price', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const id = await organization('essential');
    await seedTransactions(issuer.organizationId, template, id, 302, { issuedOn: '2026-10-05' });
    // Another month's transactions are not October's.
    await seedTransactions(issuer.organizationId, template, id, 50, { issuedOn: '2026-09-30' });

    const charge = await created(id);

    // 475 and 2 × RD$4.75 = 9.50: ITBIS on each line, 85.50 + 1.71.
    expect(charge.lines.map((line) => [line.kind, line.amount])).toEqual([
      ['plan', 475],
      ['overage', 9.5],
    ]);
    expect(charge.lines[1]!.description).toBe(
      '2 transacciones adicionales × RD$4.75 (octubre 2026)',
    );
    expect(charge).toMatchObject({ subtotal: 484.5, itbis: 87.21, total: 571.71 });
  });

  it('charges a year in the month an annual term began, and nothing in the months between', async () => {
    const id = await organization('pro', { billingInterval: 'annual' }, '2026-10-10T14:00:00Z');
    await Organization.updateOne({ _id: id }, { billingInterval: 'annual' });

    const charge = await created(id);

    expect(charge.lines[0]).toMatchObject({ amount: 8640 });
    expect(charge.lines[0]!.description).toContain('pago anual (desde octubre 2026)');
    const between = generateChargeResponseSchema.parse((await generate(id, '2026-09')).body);
    expect(between).toMatchObject({ charge: null, created: false, reason: 'nothing_to_charge' });
  });

  it('applies the tax the settings name, and none when exempt', async () => {
    await operator.put('/billing/settings', {
      tax: 'exempt',
      dueDays: 5,
      notifyEmail: '',
      paymentInstructions: '',
    });
    const id = await organization('pro');

    const charge = await created(id);

    expect(charge).toMatchObject({ tax: 'exempt', itbis: 0, total: 800, dueDate: '2026-11-18' });
  });

  it('puts how to pay in the email, when the settings say', async () => {
    await operator.put('/billing/settings', {
      tax: 'itbis18',
      dueDays: 10,
      notifyEmail: '',
      paymentInstructions: 'Banco Popular, cuenta 123, referencia: su RNC',
    });
    const id = await organization('pro');

    await created(id);

    expect(outbox.messages[0]!.text).toContain('Banco Popular, cuenta 123, referencia: su RNC');
  });
});

describe('a partner’s charge', () => {
  it('is its platform fee and each active customer’s plan at the partner’s price', async () => {
    const partner = await organization('partner');
    await customerOf(partner, 'essential', {}, '2026-10-02T14:00:00Z');
    await customerOf(partner, 'pro', { billingInterval: 'annual' }, '2026-10-02T14:00:00Z');
    await customerOf(partner, 'max', { isActive: false });

    const charge = await created(partner);

    expect(charge.lines.map((line) => [line.description, line.amount])).toEqual([
      ['Tarifa de plataforma BillingSoft — plan Socio (octubre 2026)', 1500],
      [
        'Cliente Cliente essential — plan Esencial (octubre 2026), proporcional 97%, descuento 30%',
        321.76,
      ],
      ['Cliente Cliente pro — plan Pro, pago anual (desde octubre 2026), descuento 30%', 6048],
    ]);
    expect(charge.lines[1]!.customer).toMatchObject({ razonSocial: 'Cliente essential' });
    expect(charge.subtotal).toBe(7869.76);
  });

  it('leaves out a customer that began after the month', async () => {
    const partner = await organization('partner');
    await customerOf(partner, 'pro', {}, '2026-11-05T12:00:00Z');

    const charge = await created(partner);

    expect(charge.lines).toHaveLength(1);
  });
});

describe('who is not charged', () => {
  const reasons = async (fields: Record<string, unknown>, plan: PlanId = 'pro') =>
    generateChargeResponseSchema.parse((await generate(await organization(plan, fields))).body);

  it.each([
    ['one on a trial', { trialEndsAt: new Date('2026-11-20T12:00:00Z') }, 'pro'],
    [
      'one whose trial has ended but was never subscribed',
      { trialEndsAt: new Date('2026-10-01') },
      'pro',
    ],
    ['one on a custom plan, which is quoted', {}, 'custom'],
  ] as const)('%s', async (_who, fields, plan) => {
    expect(await reasons(fields, plan)).toMatchObject({
      charge: null,
      created: false,
      reason: 'not_chargeable',
    });
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('a partner’s customer: its partner pays for it', async () => {
    const partner = await organization('partner');
    const customer = await customerOf(partner, 'pro');

    const res = generateChargeResponseSchema.parse((await generate(customer)).body);

    expect(res.reason).toBe('not_chargeable');
  });

  it('BillingSoft’s own Organization, which does not charge itself', async () => {
    const own = await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 1',
    });

    const res = generateChargeResponseSchema.parse((await generate(own._id)).body);

    expect(res.reason).toBe('not_chargeable');
  });

  it('an Organization that began after the month: it owes nothing for it', async () => {
    const id = await organization('pro', { createdAt: new Date('2026-11-02T12:00:00Z') });

    expect(generateChargeResponseSchema.parse((await generate(id)).body).reason).toBe(
      'nothing_to_charge',
    );
  });

  it('an Organization whose plan is free: there is nothing to collect', async () => {
    const id = await organization('pro', { discount: { kind: 'percent', value: 100 } });

    expect(generateChargeResponseSchema.parse((await generate(id)).body)).toMatchObject({
      created: false,
      reason: 'nothing_to_charge',
    });
  });
});

describe('generating by hand', () => {
  it('refuses a month that has not ended', async () => {
    const id = await organization('pro');

    for (const period of ['2026-11', '2026-12']) {
      const res = await generate(id, period);
      expect(res.status, period).toBe(409);
    }
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('answers the charge it already made, without making another', async () => {
    const id = await organization('pro');
    const first = await created(id);

    const again = await generate(id);

    expect(again.status).toBe(200);
    expect(generateChargeResponseSchema.parse(again.body)).toMatchObject({
      created: false,
      reason: 'exists',
      charge: { id: first.id, number: 'COB-000001' },
    });
    expect(await BillingCharge.countDocuments()).toBe(1);
    expect(outbox.messages).toHaveLength(1);
  });

  it('makes one charge when asked twice at once', async () => {
    const id = await organization('pro');

    const results = await Promise.all([generate(id), generate(id)]);

    expect(results.map((res) => res.status).sort()).toEqual([200, 201]);
    expect(await BillingCharge.countDocuments()).toBe(1);
  });

  it('numbers charges without gaps or repeats, however many are made at once', async () => {
    const ids = await Promise.all([1, 2, 3, 4, 5].map(() => organization('pro')));

    await Promise.all(ids.map((id) => generate(id)));

    const numbers = (await BillingCharge.find().lean()).map((charge) => charge.number).sort();
    expect(numbers).toEqual(['COB-000001', 'COB-000002', 'COB-000003', 'COB-000004', 'COB-000005']);
  });

  it('can charge a paused Organization: pausing only stops the monthly run', async () => {
    const id = await organization('pro', { billing: { paused: true } });

    expect((await generate(id)).status).toBe(201);
  });

  it('records who generated it', async () => {
    const id = await organization('pro');

    await generate(id);

    const [event] = await PlatformAuditEvent.find({ action: 'billing.charge_generated' });
    expect(event).toMatchObject({
      actorId: operator.operatorId,
      organizationId: id,
      details: { number: 'COB-000001', period: '2026-10', total: 944 },
    });
  });

  it('answers 404 for an Organization that does not exist, and 400 for a bad month', async () => {
    expect((await generate(new Types.ObjectId())).status).toBe(404);
    expect(
      (await operator.post('/billing/charges/generate', { organizationId: 'x', period: '2026-10' }))
        .status,
    ).toBe(404);
    const id = await organization('pro');
    expect((await generate(id, '2026-13')).status).toBe(400);
  });

  it('is not undone by an email that cannot be sent: the charge is made, unnotified', async () => {
    const failing = buildTestApp(
      {
        emailSender: { send: () => Promise.reject(new Error('Resend is down')) },
      },
      { DGII_DIRECTORY_RNC: ISSUER_RNC },
    );
    failing.clock.advance(TODAY.getTime() - failing.clock.now().getTime());
    const ops = await operatorClient(failing.app, 'other@billingsoft.net');
    const id = await organization('pro');

    const res = await ops.post('/billing/charges/generate', {
      organizationId: String(id),
      period: '2026-10',
    });

    expect(res.status).toBe(201);
    expect(generateChargeResponseSchema.parse(res.body).charge!.notifiedAt).toBeUndefined();
  });
});

describe('who a charge is emailed to', () => {
  it('prefers the billing email, then the Organization’s own, then its owner’s', async () => {
    const withBilling = await organization('pro', { billing: { email: 'cobros@example.com' } });
    const own = await organization('pro');
    const ownerOnly = await organization('pro', { email: undefined });
    const owner = await createUser('duena@example.com');
    await addMembership(owner, ownerOnly, await createRole(ownerOnly, 'admin', []), {
      isOrgOwner: true,
    });
    for (const id of [withBilling, own, ownerOnly]) await generate(id);

    expect(outbox.messages.map((message) => message.to)).toEqual([
      'cobros@example.com',
      'hotel2@example.com',
      'duena@example.com',
    ]);
  });

  it('sends nothing, and says so, when there is nobody to send it to', async () => {
    const id = await organization('pro', { email: undefined });
    const charge = await created(id);

    expect(outbox.messages).toHaveLength(0);
    const res = await operator.post(`/billing/charges/${charge.id}/notify`);
    expect(res.status).toBe(409);
  });

  it('can be sent again by hand, which records when', async () => {
    const id = await organization('pro');
    const charge = await created(id);
    outbox.messages.length = 0;

    const res = await operator.post(`/billing/charges/${charge.id}/notify`);

    expect(res.status).toBe(200);
    expect(outbox.messages).toHaveLength(1);
  });
});

describe('the monthly run', () => {
  it('charges the month that just ended to every Organization BillingSoft charges, once', async () => {
    const [pro, max] = [await organization('pro'), await organization('max')];
    await organization('pro', { trialEndsAt: new Date('2026-11-20T12:00:00Z') });
    await organization('custom');
    await organization('pro', { billing: { paused: true } });
    await organization('pro', { isActive: false });
    await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 1',
    });
    const partner = await organization('partner');
    await customerOf(partner, 'pro');

    const first = runBillingResponseSchema.parse(
      (await operator.post('/billing/charges/run')).body,
    );
    const second = runBillingResponseSchema.parse(
      (await operator.post('/billing/charges/run')).body,
    );

    // pro, max and the partner: a partner's customer is on its partner's charge.
    expect(first).toEqual({ period: '2026-10', created: 3, existing: 0, skipped: 0, failed: 0 });
    expect(second).toEqual({ period: '2026-10', created: 0, existing: 3, skipped: 0, failed: 0 });
    const charged = await BillingCharge.find().lean();
    expect(charged.map((charge) => String(charge.organizationId)).sort()).toEqual(
      [pro, max, partner].map(String).sort(),
    );
    expect(charged.every((charge) => charge.createdBy.startsWith('platform:'))).toBe(true);
  });

  it('is recorded once, when it charged something', async () => {
    await organization('pro');

    await operator.post('/billing/charges/run');
    await operator.post('/billing/charges/run');

    const events = await PlatformAuditEvent.find({ action: 'billing.charge_generated' });
    expect(events).toHaveLength(1);
    expect(events[0]!.details).toMatchObject({ period: '2026-10', created: 1 });
  });

  it('charges each Organization a month, so a later run, after November, charges November', async () => {
    const id = await organization('pro');
    await operator.post('/billing/charges/run');
    clock.advance(20 * 24 * 60 * 60 * 1000);
    // An operator's session lasts 12 hours: a new day's run is a new sign-in.
    const later = await operatorClient(app, 'later@billingsoft.net');

    const december = runBillingResponseSchema.parse(
      (await later.post('/billing/charges/run')).body,
    );

    expect(december).toMatchObject({ period: '2026-11', created: 1 });
    expect(
      (await BillingCharge.find({ organizationId: id }).sort({ period: 1 }).lean()).map(
        (c) => c.period,
      ),
    ).toEqual(['2026-10', '2026-11']);
  });
});

describe('voiding a charge', () => {
  it('cancels it, with the reason, and lets the month be charged again', async () => {
    const id = await organization('pro');
    const charge = await created(id);

    const res = await operator.post(`/billing/charges/${charge.id}/void`, {
      reason: 'Plan equivocado',
    });

    expect(res.status).toBe(200);
    expect((res.body as { charge: { status: string; voidReason: string } }).charge).toMatchObject({
      status: 'void',
      voidReason: `Plan equivocado (${operator.email})`,
    });
    const again = await created(id);
    expect(again.number).toBe('COB-000002');
    expect(await BillingCharge.countDocuments()).toBe(2);
    const [event] = await PlatformAuditEvent.find({ action: 'billing.charge_voided' });
    expect(event!.details).toMatchObject({ number: 'COB-000001', reason: 'Plan equivocado' });
  });

  it('refuses a charge that is already void, and a reason that says nothing', async () => {
    const id = await organization('pro');
    const charge = await created(id);

    expect(
      (await operator.post(`/billing/charges/${charge.id}/void`, { reason: 'x' })).status,
    ).toBe(400);
    await operator.post(`/billing/charges/${charge.id}/void`, { reason: 'Se equivocó el mes' });
    expect(
      (await operator.post(`/billing/charges/${charge.id}/void`, { reason: 'Otra vez más' }))
        .status,
    ).toBe(409);
  });

  it('answers 404 for a charge that does not exist', async () => {
    expect(
      (
        await operator.post(`/billing/charges/${String(new Types.ObjectId())}/void`, {
          reason: 'No existe',
        })
      ).status,
    ).toBe(404);
    expect((await operator.get('/billing/charges/nonsense')).status).toBe(404);
  });
});

describe('listing charges', () => {
  it('lists them newest first, with the Organization each is for, and one by one with its detail', async () => {
    const a = await organization('pro');
    const b = await organization('max');
    await created(a);
    await created(b);

    const list = chargeListResponseSchema.parse((await operator.get('/billing/charges')).body);

    expect(list).toMatchObject({ page: 1, pageSize: 25, total: 2 });
    expect(list.items.map((charge) => charge.number)).toEqual(['COB-000002', 'COB-000001']);
    expect(list.items[0]!.organization).toMatchObject({ razonSocial: 'Hotel 2' });
    const detail = chargeDetailResponseSchema.parse(
      (await operator.get(`/billing/charges/${list.items[1]!.id}`)).body,
    );
    expect(detail.charge.number).toBe('COB-000001');
    expect(detail.payments).toEqual([]);
  });

  it('filters by status, month, Organization and overdue, and pages by 25', async () => {
    const ids = await Promise.all(Array.from({ length: 27 }, () => organization('essential')));
    await Promise.all(ids.map((id) => generate(id)));
    const one = chargeListResponseSchema.parse((await operator.get('/billing/charges')).body);
    expect(one.items).toHaveLength(25);
    const two = chargeListResponseSchema.parse(
      (await operator.get('/billing/charges?page=2')).body,
    );
    expect(two.items).toHaveLength(2);

    await operator.post(`/billing/charges/${one.items[0]!.id}/void`, {
      reason: 'Prueba de filtro',
    });
    const voided = chargeListResponseSchema.parse(
      (await operator.get('/billing/charges?status=void')).body,
    );
    expect(voided.total).toBe(1);
    expect(
      chargeListResponseSchema.parse((await operator.get('/billing/charges?period=2026-09')).body)
        .total,
    ).toBe(0);
    expect(
      chargeListResponseSchema.parse(
        (await operator.get(`/billing/charges?organizationId=${String(ids[3])}`)).body,
      ).total,
    ).toBe(1);
    // Due 23 November: not overdue today, overdue once that day has passed.
    expect(
      chargeListResponseSchema.parse((await operator.get('/billing/charges?overdue=true')).body)
        .total,
    ).toBe(0);
    clock.advance(11 * 24 * 60 * 60 * 1000);
    const later = await operatorClient(app, 'later@billingsoft.net');
    const overdue = chargeListResponseSchema.parse(
      (await later.get('/billing/charges?overdue=true')).body,
    );
    expect(overdue.total).toBe(26);
    expect(overdue.items.every((charge) => charge.overdue)).toBe(true);
  });
});
