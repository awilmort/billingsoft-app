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
import {
  billingOrganization,
  billingTestApp,
  chargeItbis,
  setTestPrices,
} from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createRole, createUser } from '../../../test/fixtures';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { productionTemplate, seedTransactions } from '../../../test/usage';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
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

/** 13 November 2026, 11:00 in Santo Domingo. */
const TODAY = new Date('2026-11-13T15:00:00Z');
/** The day a plan that starts "now" started: its first cycle is today's. */
const STARTED_TODAY = '2026-11-13T12:00:00Z';

beforeEach(async () => {
  await setTestPrices();
  rncs = 0;
  ({ app, outbox, clock } = buildTestApp({}, { DGII_DIRECTORY_RNC: ISSUER_RNC }));
  clock.advance(TODAY.getTime() - clock.now().getTime());
  operator = await operatorClient(app);
  await chargeItbis();
});

/** Moves back the day an Organization's plan started: the tests live in November 2026. */
async function backdate(id: Types.ObjectId, startedAt: string) {
  await Organization.collection.updateOne(
    { _id: id },
    { $set: { createdAt: new Date(startedAt), 'contract.startedAt': new Date(startedAt) } },
  );
}

/**
 * An Organization BillingSoft charges by transfer (an operator bills it: card customers charge
 * themselves), whose plan started on `startedAt`.
 */
async function organization(
  plan: PlanId,
  fields: Record<string, unknown> = {},
  startedAt = STARTED_TODAY,
) {
  const created = await Organization.create({
    razonSocial: `Hotel ${++rncs}`,
    rnc: String(131000100 + rncs),
    plan,
    address: 'Calle 1',
    email: `hotel${rncs}@example.com`,
    ...fields,
    billing: { manual: true, ...(fields.billing as object | undefined) },
  });
  if (created.contract) await backdate(created._id, startedAt);
  else
    await Organization.collection.updateOne(
      { _id: created._id },
      { $set: { createdAt: new Date(startedAt) } },
    );
  return created._id;
}

/**
 * A customer of `partner`, added on `startedAt`: before the partner's cycles in these tests, so it
 * is in every charge, unless a test says when it was added.
 */
async function customerOf(
  partner: Types.ObjectId,
  plan: PlanId,
  fields: Record<string, unknown> = {},
  startedAt = '2026-10-01T12:00:00Z',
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

/** A custom contract of 30,000 transactions for RD$12,000 a month. */
const contracted = (startedAt = STARTED_TODAY, fields: Record<string, unknown> = {}) =>
  organization(
    'custom',
    {
      contract: { transactions: 30_000, monthlyPrice: 12_000, startedAt: new Date(startedAt) },
      ...fields,
    },
    startedAt,
  );

const generate = (id: Types.ObjectId) =>
  operator.post('/billing/charges/generate', { organizationId: String(id) });

/** The latest charge made for an Organization, when asking made one. */
const created = async (id: Types.ObjectId) => {
  const res = await generate(id);
  expect(res.status).toBe(201);
  return generateChargeResponseSchema.parse(res.body).charge!;
};

const chargesOf = (id: Types.ObjectId) =>
  BillingCharge.find({ subjectId: id }).sort({ cycleIndex: 1 }).lean();

const run = async () =>
  runBillingResponseSchema.parse((await operator.post('/billing/charges/run')).body);

describe('the charge of a plan’s first cycle', () => {
  it('is the whole plan, charged the day it starts, with its ITBIS, due in the days the settings give, and emailed', async () => {
    const id = await organization('pro');

    const charge = await created(id);

    expect(charge).toMatchObject({
      number: 'COB-000001',
      kind: 'monthly',
      period: '2026-11',
      cycleStart: '2026-11-13',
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
        description: 'Suscripción BillingSoft — plan Pro (13/11/2026 al 12/12/2026)',
        quantity: 1,
        amount: 800,
      },
    ]);
    expect(outbox.messages).toHaveLength(1);
    expect(outbox.messages[0]).toMatchObject({
      to: 'hotel1@example.com',
      subject: 'Cobro COB-000001 — noviembre 2026',
    });
    expect(outbox.messages[0]!.text).toContain('Total a pagar');
  });

  it('is not prorated: a plan that started days ago is still charged in full', async () => {
    const id = await organization('pro', {}, '2026-11-10T12:00:00Z');

    const charge = await created(id);

    expect(charge.lines[0]).toMatchObject({ amount: 800 });
    expect(charge.lines[0]!.description).toContain('(10/11/2026 al 09/12/2026)');
    expect(charge.cycleStart).toBe('2026-11-10');
  });

  it('charges the price the Organization contracted, not today’s list price', async () => {
    const id = await organization('pro');
    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', TODAY);

    const charge = await created(id);

    expect(charge.subtotal).toBe(800);
  });

  it('takes a discount off the plan, in percent or pesos', async () => {
    const percent = await organization('pro', { discount: { kind: 'percent', value: 25 } });
    const pesos = await organization('pro', { discount: { kind: 'amount', value: 100 } });

    const a = await created(percent);
    const b = await created(pesos);

    expect(a.lines[0]).toMatchObject({
      amount: 600,
      discount: { kind: 'percent', value: 25, amount: 200 },
    });
    expect(a.lines[0]!.description).toContain('descuento 25%');
    expect(b.lines[0]).toMatchObject({
      amount: 700,
      discount: { kind: 'amount', value: 100, amount: 100 },
    });
  });

  it('charges a year at once for an annual plan', async () => {
    const id = await organization('pro', { billingInterval: 'annual' });

    const charge = await created(id);

    expect(charge.lines[0]).toMatchObject({ amount: 8640 });
    expect(charge.lines[0]!.description).toContain('pago anual (desde 13/11/2026)');
  });

  it('carries no extras: there is no cycle before it', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const id = await organization('essential');
    await seedTransactions(issuer.organizationId, template, id, 302, { issuedOn: '2026-11-05' });

    const charge = await created(id);

    expect(charge.lines.map((line) => line.kind)).toEqual(['plan']);
  });
});

describe('the cycles after it', () => {
  it('are charged on the same day of each month: the plan, and the extras of the month before, at the contracted price', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    // The plan started on 13 October: cycle 1 starts today and carries October's extras.
    const id = await organization('essential', {}, '2026-10-13T12:00:00Z');
    await seedTransactions(issuer.organizationId, template, id, 302, { issuedOn: '2026-10-20' });
    // Before the plan started, and in the month after October, are not October's.
    await seedTransactions(issuer.organizationId, template, id, 50, { issuedOn: '2026-10-12' });
    await seedTransactions(issuer.organizationId, template, id, 50, { issuedOn: '2026-11-13' });

    const charge = await created(id);

    const [first, second] = await chargesOf(id);
    expect(first!.lines.map((line) => [line.kind, line.amount])).toEqual([['plan', 475]]);
    expect(second!.lines.map((line) => [line.kind, line.amount])).toEqual([
      ['plan', 475],
      ['overage', 9.5],
    ]);
    // 2 × RD$4.75, ITBIS on each line.
    expect(second!.lines[1]).toMatchObject({
      description: 'Transacciones adicionales × RD$4.75 (13/10/2026 al 31/10/2026)',
      quantity: 2,
    });
    expect(charge).toMatchObject({ cycleStart: '2026-11-13', subtotal: 484.5, itbis: 87.21 });
  });

  it('carry each calendar month’s extras once, on the first charge after the month is over', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    // Charged on the 13th since 13 September: the first month is its 18 days, the next a whole one.
    const id = await organization('essential', {}, '2026-09-13T12:00:00Z');
    await seedTransactions(issuer.organizationId, template, id, 302, { issuedOn: '2026-09-20' });
    await seedTransactions(issuer.organizationId, template, id, 303, { issuedOn: '2026-10-05' });
    // November is not over: its transactions wait for the first charge after it.
    await seedTransactions(issuer.organizationId, template, id, 305, { issuedOn: '2026-11-05' });

    await generate(id);

    const [first, second, third] = await chargesOf(id);
    expect(first!.lines.map((line) => line.kind)).toEqual(['plan']);
    // The first month has the plan's whole 300, though it is shorter than a month: 2 beyond.
    expect(second!.lines[1]).toMatchObject({
      quantity: 2,
      description: 'Transacciones adicionales × RD$4.75 (13/09/2026 al 30/09/2026)',
    });
    expect(third!.lines[1]).toMatchObject({
      quantity: 3,
      description: 'Transacciones adicionales × RD$4.75 (01/10/2026 al 31/10/2026)',
    });
    expect(await chargesOf(id)).toHaveLength(3);
  });

  it('measure each month against the plan on its own: what was not used in one is not credited to another', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const id = await organization('essential', {}, '2026-08-13T12:00:00Z');
    await seedTransactions(issuer.organizationId, template, id, 100, { issuedOn: '2026-09-20' });
    await seedTransactions(issuer.organizationId, template, id, 310, { issuedOn: '2026-10-05' });

    await generate(id);

    const charges = await chargesOf(id);
    // September used 100 of 300 and October 310: ten beyond, not none for having 90 spare.
    expect(charges.flatMap((charge) => charge.lines).filter((l) => l.kind === 'overage')).toEqual([
      expect.objectContaining({ quantity: 10 }),
    ]);
  });

  it('charge the extras of an annual plan in the months its year is not charged', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const id = await organization(
      'essential',
      { billingInterval: 'annual' },
      '2026-10-13T12:00:00Z',
    );
    await seedTransactions(issuer.organizationId, template, id, 302, { issuedOn: '2026-10-20' });

    await generate(id);

    const [first, second] = await chargesOf(id);
    expect(first!.lines.map((line) => line.amount)).toEqual([5130]);
    expect(second!.lines.map((line) => [line.kind, line.amount])).toEqual([['overage', 9.5]]);
  });

  it('are all charged when the run was late, once each, oldest first', async () => {
    const id = await organization('pro', {}, '2026-09-13T12:00:00Z');

    await generate(id);
    await generate(id);

    const all = await chargesOf(id);
    expect(all.map((charge) => [charge.cycleIndex, charge.cycleStart])).toEqual([
      [0, '2026-09-13'],
      [1, '2026-10-13'],
      [2, '2026-11-13'],
    ]);
    expect(all.map((charge) => charge.number)).toEqual(['COB-000001', 'COB-000002', 'COB-000003']);
  });

  it('are not charged before they start', async () => {
    const id = await organization('pro', {}, '2026-10-20T12:00:00Z');

    await generate(id);

    // 20 October's cycle; the next starts on 20 November.
    expect((await chargesOf(id)).map((charge) => charge.cycleStart)).toEqual(['2026-10-20']);
  });

  it('end the day before the next, which a short month does not move', async () => {
    const id = await organization('pro', {}, '2026-01-31T12:00:00Z');

    await generate(id);

    // 31 January, 28 February, 31 March, 30 April…: 31 October is the 9th, and 30 November is not here yet.
    const all = await chargesOf(id);
    expect(all.at(-1)).toMatchObject({ cycleIndex: 9, cycleStart: '2026-10-31' });
    expect(all[1]!.cycleStart).toBe('2026-02-28');
  });
});

describe('a new plan', () => {
  it('starts new cycles: it is charged in full from the day it is chosen, even the day another plan’s cycle started', async () => {
    const id = await organization('pro');
    await generate(id);
    await Organization.collection.updateOne(
      { _id: id },
      {
        $set: { plan: 'max', 'contract.monthlyPrice': 1500, 'contract.startedAt': new Date(TODAY) },
      },
    );

    const charge = await created(id);

    // Max in full, with no credit for the Pro already charged and its own cycle from today: the
    // same day, another contract, not mistaken for the cycle already charged.
    expect(charge.lines[0]).toMatchObject({ amount: 1500 });
    expect(await BillingCharge.countDocuments({ subjectId: id })).toBe(2);
  });
});

describe('a custom contract', () => {
  it('is charged its price from the day it starts, in full, and the extras of each month on the next charge', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    // From 13 October: 31,000 transactions in the first cycle, 1,000 over.
    const id = await contracted('2026-10-13T12:00:00Z');
    await seedTransactions(issuer.organizationId, template, id, 31_000, { issuedOn: '2026-10-20' });

    await generate(id);

    const [first, second] = await chargesOf(id);
    expect(first!.lines.map((line) => [line.kind, line.amount])).toEqual([['plan', 12_000]]);
    expect(first!.lines[0]!.description).toContain('plan Personalizado de');
    // 30,000 for RD$12,000 is RD$0.40 each; extras cost RD$0.50.
    expect(second!.lines.map((line) => [line.kind, line.amount])).toEqual([
      ['plan', 12_000],
      ['overage', 500],
    ]);
    expect(second!.lines[1]).toMatchObject({
      description: 'Transacciones adicionales × RD$0.50 (13/10/2026 al 31/10/2026)',
      quantity: 1000,
    });
  });

  it('charges a quoted plan, which has no contract, nothing', async () => {
    const id = await organization('custom');

    expect(generateChargeResponseSchema.parse((await generate(id)).body).reason).toBe(
      'not_chargeable',
    );
  });
});

describe('a partner’s charge', () => {
  it('is one charge for everything: its platform fee and each plan its active customers use', async () => {
    const partner = await organization('partner');
    await customerOf(partner, 'essential');
    // A customer is charged monthly, like its partner: this one’s own interval does not matter.
    await customerOf(partner, 'pro', { billingInterval: 'annual' });
    await customerOf(partner, 'max', { isActive: false });

    const result = generateChargeResponseSchema.parse((await generate(partner)).body);

    expect(result.created).toBe(true);
    expect(await BillingCharge.countDocuments({ organizationId: partner })).toBe(1);
    expect(
      result.charge!.lines.map((line) => [line.description, line.quantity, line.amount]),
    ).toEqual([
      ['Tarifa de plataforma BillingSoft — plan Socio (13/11/2026 al 12/12/2026)', 1, 1500],
      ['Clientes — plan Esencial (13/11/2026 al 12/12/2026), descuento 30%', 1, 332.5],
      ['Clientes — plan Pro (13/11/2026 al 12/12/2026), descuento 30%', 1, 560],
    ]);
    expect(result.charge).toMatchObject({ subtotal: 2392.5, itbis: 430.65, total: 2823.15 });
  });

  it('has a line for each plan, with how many customers are on it, however many customers there are', async () => {
    const partner = await organization('partner');
    for (let i = 0; i < 100; i++) await customerOf(partner, 'essential');
    for (let i = 0; i < 35; i++) await customerOf(partner, 'pro');

    const result = generateChargeResponseSchema.parse((await generate(partner)).body);

    expect(await BillingCharge.countDocuments()).toBe(1);
    expect(result.charge!.lines.map((line) => [line.quantity, line.amount])).toEqual([
      [1, 1500],
      [100, 33_250],
      [35, 19_600],
    ]);
    expect(result.charge!.lines[1]!.discount).toMatchObject({
      kind: 'percent',
      value: 30,
      amount: 14_250,
    });
    expect(result.charge!.subtotal).toBe(1500 + 33_250 + 19_600);
  });

  it('charges the same partner again each month, once, with the customers it has by then', async () => {
    const partner = await organization('partner', {}, '2026-10-13T12:00:00Z');
    await customerOf(partner, 'essential');
    await generate(partner);
    // Added today, after the second cycle began: it is in the third.
    await customerOf(partner, 'pro', {}, TODAY.toISOString());
    clock.advance(31 * 24 * 60 * 60 * 1000);
    const later = await operatorClient(app, 'later@billingsoft.net');

    await later.post('/billing/charges/run');

    const [one, two, three] = await BillingCharge.find({ subjectId: partner })
      .sort({ cycleIndex: 1 })
      .lean();
    expect(one!.lines).toHaveLength(2);
    expect(two!.lines).toHaveLength(2);
    expect(three!.lines.map((line) => [line.quantity, line.amount])).toEqual([
      [1, 1500],
      [1, 332.5],
      [1, 560],
    ]);
  });

  it('leaves a customer added after the cycle began out of that cycle’s charge, even when it is made late', async () => {
    const partner = await organization('partner');
    // Added an hour after the partner’s plan started, before the run made its charge.
    await customerOf(partner, 'pro', {}, '2026-11-13T13:00:00Z');

    await generate(partner);

    const charge = await BillingCharge.findOne({ subjectId: partner }).lean();
    expect(charge!.lines.map((line) => line.amount)).toEqual([1500]);
  });

  it('puts in the first charge every customer the partner had when it started to pay, the same day included', async () => {
    const partner = await organization('partner');
    await customerOf(partner, 'essential', {}, '2026-10-01T12:00:00Z');
    // Added the day the partner started, an hour before it did.
    await customerOf(partner, 'essential', {}, '2026-11-13T11:00:00Z');

    await generate(partner);

    const charge = await BillingCharge.findOne({ subjectId: partner }).lean();
    expect(charge!.lines.map((line) => [line.quantity, line.amount])).toEqual([
      [1, 1500],
      [2, 665],
    ]);
  });

  it('makes a partner’s month one charge: the fee, what it had in full, what it added prorated, and those in full', async () => {
    // Started today (13 November) with two customers; three were added on the 15th and four on the 29th.
    const partner = await organization('partner');
    await customerOf(partner, 'essential');
    await customerOf(partner, 'essential');
    await generate(partner);
    const prorated = (days: number, amount: number) => ({
      plan: 'essential',
      days,
      cycleDays: 30,
      amount,
      since: clock.now(),
    });
    for (const [added, days, amount] of [
      ['2026-11-15T14:00:00Z', 28, 310.33],
      ['2026-11-15T15:00:00Z', 28, 310.33],
      ['2026-11-15T16:00:00Z', 28, 310.33],
      ['2026-11-29T14:00:00Z', 14, 155.17],
      ['2026-11-29T15:00:00Z', 14, 155.17],
      ['2026-11-29T16:00:00Z', 14, 155.17],
      ['2026-11-29T17:00:00Z', 14, 155.17],
    ] as const) {
      const id = await customerOf(partner, 'essential', {}, added);
      await Organization.collection.updateOne(
        { _id: id },
        { $set: { pendingProration: prorated(days, amount) } },
      );
    }
    clock.advance(31 * 24 * 60 * 60 * 1000);
    const later = await operatorClient(app, 'later@billingsoft.net');

    await later.post('/billing/charges/run');

    const charges = await BillingCharge.find({ subjectId: partner }).sort({ cycleIndex: 1 }).lean();
    expect(charges).toHaveLength(2);
    const lines = charges[1]!.lines.map((line) => [line.kind, line.quantity, line.amount]);
    expect(lines).toHaveLength(4);
    expect(lines).toEqual(
      expect.arrayContaining([
        ['plan', 1, 1500],
        ['plan', 9, 2992.5],
        ['plan', 3, 930.99],
        ['plan', 4, 620.68],
      ]),
    );
    expect(await BillingCharge.countDocuments({ organizationId: partner })).toBe(2);
  });

  it('carries the extras of every customer’s last cycle by the price of each, and a customer on a contract is charged the partner’s price for it', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const partner = await organization('partner', {}, '2026-10-13T12:00:00Z');
    const customer = await customerOf(partner, 'custom', {
      contract: { transactions: 30_000, monthlyPrice: 12_000, startedAt: new Date() },
    });
    const small = await customerOf(partner, 'essential');
    const other = await customerOf(partner, 'essential');
    await seedTransactions(issuer.organizationId, template, customer, 31_000, {
      issuedOn: '2026-10-20',
    });
    await seedTransactions(issuer.organizationId, template, small, 302, { issuedOn: '2026-10-20' });
    await seedTransactions(issuer.organizationId, template, other, 303, { issuedOn: '2026-10-20' });

    await generate(partner);

    const [, second] = await BillingCharge.find({ subjectId: partner })
      .sort({ cycleIndex: 1 })
      .lean();
    // One line of extras for each price: the two small plans' are added up.
    expect(second!.lines.map((line) => [line.kind, line.quantity, line.amount])).toEqual([
      ['plan', 1, 1500],
      ['plan', 1, 8400],
      ['plan', 2, 665],
      ['overage', 1000, 500],
      ['overage', 5, 23.75],
    ]);
    expect(await BillingCharge.countDocuments()).toBe(2);
  });

  it('carries what customers added in the cycle before owe for its days, once, and not before', async () => {
    const partner = await organization('partner', {}, '2026-10-13T12:00:00Z');
    const added = await customerOf(partner, 'pro', {}, '2026-10-20T12:00:00Z');
    const waiting = { plan: 'pro', days: 7, cycleDays: 31, amount: 126.45, since: clock.now() };
    await Organization.collection.updateOne(
      { _id: added },
      { $set: { pendingProration: waiting } },
    );
    const second = await customerOf(partner, 'pro', {}, '2026-10-21T12:00:00Z');
    await Organization.collection.updateOne(
      { _id: second },
      { $set: { pendingProration: waiting } },
    );

    await generate(partner);

    const charges = await BillingCharge.find({ subjectId: partner }).sort({ cycleIndex: 1 }).lean();
    // The first cycle’s charge was made as if the run were late: it carries them, and clears them.
    expect(
      charges[0]!.lines.map((line) => [line.description, line.quantity, line.amount]),
    ).toContainEqual(['Clientes agregados — plan Pro, prorrateo de 7 de 31 días', 2, 252.9]);
    expect(charges[1]!.lines.map((line) => line.description)).not.toContainEqual(
      expect.stringContaining('prorrateo'),
    );
    expect(await Organization.countDocuments({ pendingProration: { $exists: true } })).toBe(0);
  });

  it('waits for its trial, which its customers share', async () => {
    const partner = await organization('partner', {
      trialEndsAt: new Date('2026-11-20T12:00:00Z'),
    });
    await customerOf(partner, 'pro');

    const res = generateChargeResponseSchema.parse((await generate(partner)).body);

    expect(res).toMatchObject({ created: false, reason: 'not_chargeable' });
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('is never made for a customer by itself: its partner pays for it', async () => {
    const partner = await organization('partner');
    const customer = await customerOf(partner, 'pro');

    const res = generateChargeResponseSchema.parse((await generate(customer)).body);

    expect(res.reason).toBe('not_chargeable');
    expect(await BillingCharge.countDocuments({ subjectId: customer })).toBe(0);
  });
});

describe('who is not charged', () => {
  const reasons = async (fields: Record<string, unknown>, plan: PlanId = 'pro') =>
    generateChargeResponseSchema.parse((await generate(await organization(plan, fields))).body);

  it.each([
    ['one on a trial', { trialEndsAt: new Date('2026-11-20T12:00:00Z') }, 'pro'],
    ['one that is not active', { isActive: false }, 'pro'],
    ['one on a custom plan with no contract, which is quoted', {}, 'custom'],
  ] as const)('%s', async (_who, fields, plan) => {
    expect(await reasons(fields, plan)).toMatchObject({
      charge: null,
      created: false,
      reason: 'not_chargeable',
    });
    expect(await BillingCharge.countDocuments()).toBe(0);
  });

  it('one that pays by card, which charges itself', async () => {
    const id = await organization('pro', { billing: { manual: false } });

    const res = generateChargeResponseSchema.parse((await generate(id)).body);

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

  it('an Organization whose plan is free: there is nothing to collect', async () => {
    const id = await organization('pro', { discount: { kind: 'percent', value: 100 } });

    expect(generateChargeResponseSchema.parse((await generate(id)).body)).toMatchObject({
      created: false,
      reason: 'nothing_to_charge',
    });
  });

  it('an Organization whose first cycle has not started: it owes nothing yet', async () => {
    const id = await organization('pro', {}, '2026-11-20T12:00:00Z');

    expect(generateChargeResponseSchema.parse((await generate(id)).body).reason).toBe(
      'nothing_to_charge',
    );
  });
});

describe('generating by hand', () => {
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

  it('can charge a paused Organization: pausing only stops the run', async () => {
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
      details: { numbers: ['COB-000001'], total: 944 },
    });
  });

  it('answers 404 for an Organization that does not exist', async () => {
    expect((await generate(new Types.ObjectId())).status).toBe(404);
    expect((await operator.post('/billing/charges/generate', { organizationId: 'x' })).status).toBe(
      404,
    );
  });

  it('is not undone by an email that cannot be sent: the charge is made, unnotified', async () => {
    const failing = buildTestApp(
      { emailSender: { send: () => Promise.reject(new Error('Resend is down')) } },
      { DGII_DIRECTORY_RNC: ISSUER_RNC },
    );
    failing.clock.advance(TODAY.getTime() - failing.clock.now().getTime());
    const ops = await operatorClient(failing.app, 'other@billingsoft.net');
    const id = await organization('pro');

    const res = await ops.post('/billing/charges/generate', { organizationId: String(id) });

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

describe('the run', () => {
  it('makes the charges of every Organization BillingSoft charges by transfer, once: a partner’s customers are in its own', async () => {
    const pro = await organization('pro');
    const contract = await contracted();
    const partner = await organization('partner');
    await customerOf(partner, 'pro');
    // Not charged: a trial, a quote, a pause, an inactive one, a card, BillingSoft itself.
    await organization('pro', { trialEndsAt: new Date('2026-11-20T12:00:00Z') });
    await organization('custom');
    await organization('pro', { billing: { paused: true } });
    await organization('pro', { isActive: false });
    await organization('pro', { billing: { manual: false } });
    await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 1',
    });

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({ created: 3, existing: 0, failed: 0 });
    expect(second).toMatchObject({ created: 0, failed: 0 });
    const charged = await BillingCharge.find().lean();
    expect(charged.map((charge) => String(charge.subjectId)).sort()).toEqual(
      [pro, contract, partner].map(String).sort(),
    );
    expect(charged.every((charge) => charge.createdBy.startsWith('platform:'))).toBe(true);
  });

  it('is recorded once, when it charged something', async () => {
    await organization('pro');

    await run();
    await run();

    const events = await PlatformAuditEvent.find({ action: 'billing.charge_generated' });
    expect(events).toHaveLength(1);
    expect(events[0]!.details).toMatchObject({ created: 1 });
  });

  it('charges each cycle as it starts: the next, a month later', async () => {
    const id = await organization('pro');
    await run();
    clock.advance(31 * 24 * 60 * 60 * 1000);
    // An operator's session lasts 12 hours: a new day's run is a new sign-in.
    const later = await operatorClient(app, 'later@billingsoft.net');

    const december = runBillingResponseSchema.parse(
      (await later.post('/billing/charges/run')).body,
    );

    expect(december).toMatchObject({ created: 1 });
    expect((await chargesOf(id)).map((charge) => charge.cycleStart)).toEqual([
      '2026-11-13',
      '2026-12-13',
    ]);
  });
});

describe('voiding a charge', () => {
  it('cancels it, with the reason, and lets the cycle be charged again', async () => {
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
    await operator.post(`/billing/charges/${charge.id}/void`, { reason: 'Se equivocó el ciclo' });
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
  it('lists a charge stored before its lines had a quantity, as lines of one', async () => {
    const id = await organization('pro');
    await BillingCharge.collection.insertOne({
      organizationId: id,
      number: 'COB-000777',
      kind: 'monthly',
      period: '2026-10',
      lines: [{ kind: 'plan', description: 'Suscripción BillingSoft — plan Pro', amount: 800 }],
      subtotal: 800,
      tax: 'exempt',
      itbis: 0,
      total: 800,
      paidAmount: 0,
      balance: 800,
      status: 'open',
      dueDate: '2026-11-10',
      isCurrent: true,
      createdBy: 'test',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const list = await operator.get('/billing/charges');
    const detail = chargeListResponseSchema.parse(list.body);

    expect(list.status).toBe(200);
    expect(detail.items[0]!.lines).toEqual([
      {
        kind: 'plan',
        description: 'Suscripción BillingSoft — plan Pro',
        quantity: 1,
        amount: 800,
      },
    ]);
  });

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

describe('the extras of a plan that ends or is replaced', () => {
  /**
   * Ends the plan of `id` with `change`, as any save does, then dates the end: the hook reads the
   * real clock, the tests live on the test clock's day, 13 November.
   */
  async function end(
    id: Types.ObjectId,
    change: (organization: OrganizationDocument) => void,
    endsOn: string,
  ) {
    const found = (await Organization.findById(id))!;
    change(found);
    await found.save();
    await Organization.collection.updateOne(
      { _id: id },
      { $set: { 'closedContracts.0.endedAt': TODAY, 'closedContracts.0.endsOn': endsOn } },
    );
  }
  const deactivate = (organization: OrganizationDocument) => organization.set('isActive', false);
  const settlements = () =>
    BillingCharge.find({ kind: 'settlement' }).sort({ createdAt: 1 }).lean();

  /** An Esencial plan charged since 13 October, with its two charges made. */
  async function charged() {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const id = await organization('essential', {}, '2026-10-13T12:00:00Z');
    const seed = (count: number, issuedOn: string, owner = id) =>
      seedTransactions(issuer.organizationId, template, owner, count, { issuedOn });
    await generate(id);
    return { id, seed, issuer, template };
  }

  it('is charged when an operator deactivates it: the extras no next charge will carry, today’s included', async () => {
    const { id, seed } = await charged();
    // October's 2 extras were on the charge of 13 November; November's are not on any.
    await seed(302, '2026-10-20');
    await seed(305, '2026-11-05');
    await seed(20, '2026-11-13');

    await end(id, deactivate, '2026-11-14');
    const summary = await run();

    const [charge] = await settlements();
    expect(summary.created).toBe(1);
    expect(charge).toMatchObject({ organizationId: id, kind: 'settlement', period: '2026-11' });
    // 325 in November, 25 beyond the 300 included, at RD$4.75.
    expect(charge!.lines).toHaveLength(1);
    expect(charge!.lines[0]).toMatchObject({ kind: 'overage', quantity: 25, amount: 118.75 });
    expect(charge!.lines[0]!.description).toContain('(01/11/2026 al 13/11/2026)');
    expect((await Organization.findById(id))!.closedContracts).toHaveLength(0);
  });

  it('is charged for the months a voided charge would have carried', async () => {
    const { id, seed } = await charged();
    await seed(302, '2026-10-20');
    await seed(305, '2026-11-05');
    // The charge of 13 November, which carried October's extras, was cancelled.
    await BillingCharge.updateOne(
      { subjectId: id, cycleIndex: 1 },
      { $set: { isCurrent: false, status: 'void' } },
    );

    await end(id, deactivate, '2026-11-14');
    await run();

    const [charge] = await settlements();
    // October 2 and November 5, each month against its own 300.
    expect(charge!.lines[0]).toMatchObject({ quantity: 7 });
    expect(charge!.lines[0]!.description).toContain('(13/10/2026 al 13/11/2026)');
  });

  it('is charged when its plan is replaced: the old plan’s until the day the new one starts', async () => {
    const { id, seed } = await charged();
    await seed(305, '2026-11-05');
    // On the day the Pro plan starts the new plan counts: those are its own transactions.
    await seed(10, '2026-11-13');

    await end(
      id,
      (organization) => {
        organization.set('plan', 'pro');
        organization.set('contract', { monthlyPrice: 800, startedAt: TODAY });
      },
      '2026-11-13',
    );
    await run();

    const [charge] = await settlements();
    // November 1 to 12 on Esencial: 305, 5 beyond.
    expect(charge!.lines[0]).toMatchObject({ quantity: 5, amount: 23.75 });
    expect(charge!.lines[0]!.description).toContain('(01/11/2026 al 12/11/2026)');
    // The new plan is charged on its own, in full, and counts from its day.
    const [plan] = await BillingCharge.find({ subjectId: id, kind: 'monthly', cycleIndex: 0 })
      .sort({ createdAt: -1 })
      .lean();
    expect(plan!.lines[0]).toMatchObject({ kind: 'plan', amount: 800 });
  });

  it('is charged when it chooses to pay by card instead, which has no extras of its own', async () => {
    const { id, seed } = await charged();
    await seed(305, '2026-11-05');

    await end(id, (organization) => organization.set('billing.manual', undefined), '2026-11-13');
    await run();

    expect((await settlements())[0]!.lines[0]).toMatchObject({ quantity: 5 });
  });

  it('charges a partner’s customer’s extras to the partner, as a charge of its own', async () => {
    const context = billingTestApp();
    const issuer = await billingOrganization(context, '131000200');
    const template = await productionTemplate(issuer.admin, issuer.customerId);
    const partner = await organization('partner', {}, '2026-10-13T12:00:00Z');
    const customer = await customerOf(partner, 'essential');
    await generate(partner);
    await seedTransactions(issuer.organizationId, template, customer, 305, {
      issuedOn: '2026-11-05',
    });

    await end(customer, deactivate, '2026-11-14');
    await run();

    const [charge] = await settlements();
    expect(charge).toMatchObject({ organizationId: partner, kind: 'settlement' });
    expect(charge!.lines[0]).toMatchObject({ quantity: 5 });
    expect(charge!.lines[0]!.description).toContain('Cliente essential');
  });

  it('is charged once, however many times the run is made', async () => {
    const { id, seed } = await charged();
    await seed(305, '2026-11-05');
    await end(id, deactivate, '2026-11-14');
    const kept = (await Organization.findById(id).lean())!.closedContracts![0]!;

    await run();
    await run();
    // A run that failed between the charge and removing the contract finds the charge, not a new one.
    await Organization.collection.updateOne(
      { _id: id },
      { $push: { closedContracts: kept } as never },
    );
    await run();

    expect(await settlements()).toHaveLength(1);
    expect((await Organization.findById(id))!.closedContracts).toHaveLength(0);
  });

  it('charges nothing when it did not go beyond its plan, and forgets the contract', async () => {
    const { id, seed } = await charged();
    await seed(250, '2026-11-05');

    await end(id, deactivate, '2026-11-14');
    await run();

    expect(await settlements()).toHaveLength(0);
    expect((await Organization.findById(id))!.closedContracts).toHaveLength(0);
  });

  it('charges nothing to a paused Organization, like any charge', async () => {
    const { id, seed } = await charged();
    await seed(305, '2026-11-05');
    await Organization.updateOne({ _id: id }, { $set: { 'billing.paused': true } });

    await end(id, deactivate, '2026-11-14');
    await run();

    expect(await settlements()).toHaveLength(0);
  });

  it('is never kept for an Organization BillingSoft charges by card: what it issued beyond its plan it bought', async () => {
    const id = await organization('essential', { billing: { manual: false } });

    const found = (await Organization.findById(id))!;
    deactivate(found);
    await found.save();

    expect((await Organization.findById(id))!.closedContracts ?? []).toHaveLength(0);
  });

  it('stays owed when the Organization pays by card afterwards: it is for transactions already issued', async () => {
    const { id, seed } = await charged();
    await seed(305, '2026-11-05');
    await end(id, deactivate, '2026-11-14');
    await run();

    const [charge] = await settlements();
    expect(charge).toMatchObject({ status: 'open', isCurrent: true });
  });
});
