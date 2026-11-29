import {
  billingOrganizationListResponseSchema,
  subscriptionResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { pino } from 'pino';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TestClock, TestOutbox } from '../../../test/app';
import { authorizeSequences, billingOrganization, billingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { BillingCharge } from './billingCharge.model';
import { BillingSettingsModel } from './billingSettings.model';
import { createLocks, type Locks } from './locks';

useTestDatabase();

const ISSUER_RNC = '131000099';
/** 13 November 2026, 11:00 in Santo Domingo. */
const TODAY = new Date('2026-11-13T15:00:00Z');

let app: Express;
let clock: TestClock;
let outbox: TestOutbox;
let operator: OperatorClient;
let locks: Locks;
let customerId: Types.ObjectId;
let customer: DashboardUser;
let numbers = 0;

beforeEach(async () => {
  const context = billingTestApp({ DGII_DIRECTORY_RNC: ISSUER_RNC });
  ({ app, clock, outbox } = context);
  clock.advance(TODAY.getTime() - clock.now().getTime());
  const issuer = await billingOrganization(context, ISSUER_RNC);
  await Organization.updateOne(
    { _id: issuer.organizationId },
    { ambiente: 'ecf', plan: 'partner' },
  );
  await authorizeSequences(issuer.admin);
  operator = await operatorClient(app);
  await BillingSettingsModel.create({ tax: 'exempt', paymentInstructions: 'Banco Popular 123' });
  locks = createLocks({
    logger: pino({ level: 'silent' }),
    now: clock.now,
    emailSender: outbox,
    appOrigin: 'http://app.test',
  });

  // A custom contract, which pays by transfer.
  const created = await Organization.create({
    razonSocial: 'Panadería Ejemplo',
    rnc: '131000301',
    plan: 'custom',
    email: 'panaderia@example.com',
    contract: {
      transactions: 30_000,
      monthlyPrice: 12_000,
      startedAt: new Date('2026-10-01T12:00:00Z'),
    },
  });
  customerId = created._id;
  customer = await dashboardUser(app, customerId, ['billing.subscription.manage']);
  outbox.messages.length = 0;
});

/** A charge to pay by transfer, due on `dueDate`. */
const chargeDue = (dueDate: string, fields: Record<string, unknown> = {}, id = customerId) =>
  BillingCharge.create({
    organizationId: id,
    number: `COB-${String(100_000 + ++numbers)}`,
    kind: 'monthly',
    period: '2026-10',
    lines: [{ kind: 'plan', description: 'Plan', amount: 12_000 }],
    subtotal: 12_000,
    tax: 'exempt',
    itbis: 0,
    total: 12_000,
    balance: 12_000,
    status: 'open',
    dueDate,
    createdBy: 'test',
    ...fields,
  });

const lockOf = async (id = customerId) => (await Organization.findById(id))!.lock;
const subscription = async () =>
  subscriptionResponseSchema.parse((await customer.get('/subscription')).body).subscription;

describe('locking for a transfer that was not confirmed', () => {
  it('locks an Organization whose charge is unpaid more than 3 days after it was due, and tells it', async () => {
    // Due on the 9th: the 13th is four days after.
    await chargeDue('2026-11-09');

    const result = await locks.sweep();

    expect(result).toEqual({ locked: 1 });
    expect(await lockOf()).toMatchObject({ reason: 'overdue' });
    const email = outbox.messages.find((message) => message.to === 'panaderia@example.com');
    expect(email!.subject).toBe('Su cuenta de BillingSoft está bloqueada');
    expect(email!.text).toContain('12,000.00');
  });

  it('leaves it be during the days of grace, and the day it is due', async () => {
    await chargeDue('2026-11-10');

    expect(await locks.sweep()).toEqual({ locked: 0 });
    expect(await lockOf()).toBeUndefined();
  });

  it('does not look at what is paid, cancelled, replaced or paid by card', async () => {
    await chargeDue('2026-10-01', { status: 'paid', balance: 0 });
    await chargeDue('2026-10-01', { status: 'void', isCurrent: false });
    await chargeDue('2026-10-01', { kind: 'subscription' });

    expect(await locks.sweep()).toEqual({ locked: 0 });
  });

  it('counts a charge only part paid as unpaid', async () => {
    await chargeDue('2026-11-01', { status: 'partial', balance: 4000 });

    expect(await locks.sweep()).toEqual({ locked: 1 });
  });

  it('locks a charge for the days a partner’s new customer had as well', async () => {
    await chargeDue('2026-11-01', { kind: 'proration' });

    expect(await locks.sweep()).toEqual({ locked: 1 });
  });

  it('locks once: a second pass, and an operator’s lock, are left as they are', async () => {
    await chargeDue('2026-11-01');
    await locks.sweep();
    outbox.messages.length = 0;
    const second = await locks.sweep();
    await locks.lock(customerId, 'ops@billingsoft.net', 'Habló con el dueño');
    const third = await locks.sweep();

    expect([second.locked, third.locked]).toEqual([0, 0]);
    expect(outbox.messages).toHaveLength(0);
    expect(await lockOf()).toMatchObject({ reason: 'operator', note: 'Habló con el dueño' });
  });

  it('does not lock an Organization whose billing an operator paused, or one that is deactivated', async () => {
    await chargeDue('2026-11-01');
    await Organization.updateOne({ _id: customerId }, { 'billing.paused': true });
    expect(await locks.sweep()).toEqual({ locked: 0 });

    await Organization.updateOne({ _id: customerId }, { 'billing.paused': false, isActive: false });
    expect(await locks.sweep()).toEqual({ locked: 0 });
  });

  it('is lifted when the payment is confirmed', async () => {
    const charge = await chargeDue('2026-11-01');
    await locks.sweep();

    const res = await operator.post(`/billing/charges/${charge.id}/payments`, {
      amount: 12_000,
      method: 'transfer',
      reference: 'TRF-1',
    });

    expect(res.status).toBe(201);
    expect(await lockOf()).toBeUndefined();
  });

  it('stays while another charge is still overdue', async () => {
    const first = await chargeDue('2026-10-01');
    await chargeDue('2026-11-01');
    await locks.sweep();

    await operator.post(`/billing/charges/${first.id}/payments`, {
      amount: 12_000,
      method: 'transfer',
      reference: 'TRF-1',
    });

    expect(await lockOf()).toMatchObject({ reason: 'overdue' });
  });

  it('is lifted when the charge is cancelled', async () => {
    const charge = await chargeDue('2026-11-01');
    await locks.sweep();

    await operator.post(`/billing/charges/${charge.id}/void`, { reason: 'Se cobró dos veces.' });

    expect(await lockOf()).toBeUndefined();
  });

  it('is not lifted by a payment when an operator locked it', async () => {
    const charge = await chargeDue('2026-11-01');
    await locks.lock(customerId, 'ops@billingsoft.net');

    await operator.post(`/billing/charges/${charge.id}/payments`, {
      amount: 12_000,
      method: 'transfer',
      reference: 'TRF-1',
    });

    expect(await lockOf()).toMatchObject({ reason: 'operator' });
  });

  it('is shown as the reason in its subscription, with nothing else changed', async () => {
    await chargeDue('2026-11-01');
    await locks.sweep();

    expect(await subscription()).toMatchObject({ status: 'locked', lockedReason: 'overdue' });
  });
});

describe('locking by hand', () => {
  it('is done by an operator with what they found, recorded, and shown in the console', async () => {
    const res = await operator.post(`/billing/organizations/${String(customerId)}/lock`, {
      note: 'La transferencia no existe; hablé con el contador.',
    });

    expect(res.status).toBe(200);
    expect(await lockOf()).toMatchObject({
      reason: 'operator',
      by: operator.email,
      note: 'La transferencia no existe; hablé con el contador.',
    });
    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.account_locked' })).toBe(1);
    const listed = billingOrganizationListResponseSchema
      .parse((await operator.get('/billing/organizations')).body)
      .items.find((item) => item.id === String(customerId));
    expect(listed!.lock).toMatchObject({ reason: 'operator', by: operator.email });
    expect(await subscription()).toMatchObject({ status: 'locked', lockedReason: 'operator' });
  });

  it('takes over from the lock the job put, so only an operator lifts it', async () => {
    await chargeDue('2026-11-01');
    await locks.sweep();

    await operator.post(`/billing/organizations/${String(customerId)}/lock`, {});

    expect(await lockOf()).toMatchObject({ reason: 'operator' });
  });

  it('is lifted by an operator, and recorded', async () => {
    await operator.post(`/billing/organizations/${String(customerId)}/lock`, {});

    const res = await operator.delete(`/billing/organizations/${String(customerId)}/lock`);

    expect(res.status).toBe(200);
    expect(await lockOf()).toBeUndefined();
    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.account_unlocked' })).toBe(1);
    expect((await subscription()).status).toBe('active');
  });

  it('does not lift the lock a payment is awaited for: that is lifted by the payment', async () => {
    await chargeDue('2026-11-01');
    await locks.sweep();

    const res = await operator.delete(`/billing/organizations/${String(customerId)}/lock`);

    expect(res.status).toBe(409);
    expect(await lockOf()).toMatchObject({ reason: 'overdue' });
  });

  it('records nothing when there was nothing to do, and answers 404 for an unknown Organization', async () => {
    const id = String(customerId);
    await operator.delete(`/billing/organizations/${id}/lock`);
    await operator.post(`/billing/organizations/${id}/lock`, {});
    await operator.post(`/billing/organizations/${id}/lock`, {});

    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.account_locked' })).toBe(1);
    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.account_unlocked' })).toBe(0);
    expect(
      (await operator.post('/billing/organizations/64b000000000000000000000/lock', {})).status,
    ).toBe(404);
  });

  it('is for operators: an Organization’s own user cannot reach it', async () => {
    const res = await customer.post(`/billing/organizations/${String(customerId)}/lock`, {});

    expect(res.status).toBe(404);
  });

  it('locks a partner’s customers with it, which is shown in their subscription', async () => {
    const mine = await Organization.create({
      razonSocial: 'Cliente de socio',
      rnc: '900000001',
      plan: 'pro',
      partnerId: customerId,
      externalRef: 'x',
    });
    const user = await dashboardUser(app, mine._id, ['billing.subscription.manage']);
    await operator.post(`/billing/organizations/${String(customerId)}/lock`, {});

    const res = await user.get('/subscription');

    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      status: 'locked',
      lockedReason: 'operator',
    });
  });
});
