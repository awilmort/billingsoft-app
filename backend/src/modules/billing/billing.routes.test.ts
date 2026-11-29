import {
  billingOrganizationListResponseSchema,
  billingOrganizationSchema,
  billingOverviewSchema,
  billingSettingsResponseSchema,
  type PlanId,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { pino } from 'pino';
import { createIssuerResolver } from './issuer';
import { z } from 'zod';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHeaders, buildTestApp, type TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { FakeDgii } from '../../../test/fakeDgii';
import { chargeItbis } from '../../../test/billing';
import { createIssuer } from '../../../test/fixtures';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { Certificate } from '../certificates/certificate.model';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { BillingCharge } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import { BillingSettingsModel } from './billingSettings.model';

useTestDatabase();

const ISSUER_RNC = '131000099';
const TODAY = new Date('2026-11-13T15:00:00Z');

let app: Express;
let clock: TestClock;
let dataKeys: ReturnType<typeof buildTestApp>['dataKeys'];
let operator: OperatorClient;

beforeEach(async () => {
  ({ app, clock, dataKeys } = buildTestApp({}, { DGII_DIRECTORY_RNC: ISSUER_RNC }));
  clock.advance(TODAY.getTime() - clock.now().getTime());
  operator = await operatorClient(app);
  await chargeItbis();
});

describe('GET/PUT /api/platform/billing/settings', () => {
  const SETTINGS = {
    tax: 'itbis18',
    dueDays: 15,
    notifyEmail: 'contabilidad@billingsoft.net',
    paymentInstructions: 'Banco Popular, cuenta 123',
    receiptPhone: '809-555-0100',
    cardFeePercent: 4.9,
    cardFeeFixed: 24,
  };

  it('starts exempt from ITBIS, ten days to pay, and nothing else', async () => {
    await BillingSettingsModel.deleteMany({}); // nothing set yet
    const res = await operator.get('/billing/settings');

    expect(res.status).toBe(200);
    expect(billingSettingsResponseSchema.parse(res.body).settings).toEqual({
      tax: 'exempt',
      dueDays: 10,
      notifyEmail: '',
      paymentInstructions: '',
      receiptPhone: '',
      // What HandyPay charges (4.9% + US$0.40 at about RD$60), which the customer pays.
      cardFeePercent: 4.9,
      cardFeeFixed: 24,
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('saves them, answers them, and records exactly what changed and who changed it', async () => {
    const res = await operator.put('/billing/settings', SETTINGS);

    expect(res.status).toBe(200);
    expect(billingSettingsResponseSchema.parse(res.body).settings).toEqual(SETTINGS);
    expect(
      billingSettingsResponseSchema.parse((await operator.get('/billing/settings')).body).settings,
    ).toEqual(SETTINGS);
    const [event] = await PlatformAuditEvent.find({ action: 'billing.settings_updated' });
    expect(event).toMatchObject({
      actorId: operator.operatorId,
      details: {
        dueDays: { from: 10, to: 15 },
        notifyEmail: { from: '', to: 'contabilidad@billingsoft.net' },
        paymentInstructions: { from: '', to: 'Banco Popular, cuenta 123' },
      },
    });
    expect((event!.details as Record<string, unknown>).tax).toBeUndefined();
  });

  it('records nothing when nothing changed', async () => {
    await operator.put('/billing/settings', SETTINGS);
    await operator.put('/billing/settings', SETTINGS);

    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.settings_updated' })).toBe(1);
  });

  it('keeps one row of settings however many times they are saved', async () => {
    await operator.put('/billing/settings', SETTINGS);
    await operator.put('/billing/settings', { ...SETTINGS, dueDays: 20 });

    expect(await BillingSettingsModel.countDocuments()).toBe(1);
  });

  it.each([
    ['a tax that does not exist', { tax: 'itbis99' }],
    ['a negative number of days', { dueDays: -1 }],
    ['more than 90 days', { dueDays: 91 }],
    ['days that are not whole', { dueDays: 1.5 }],
    ['an email that is not one', { notifyEmail: 'no es un correo' }],
    ['instructions that are too long', { paymentInstructions: 'x'.repeat(2001) }],
    ['a field that is not a setting', { currency: 'USD' }],
  ])('refuses %s, changing nothing', async (_case, change) => {
    const res = await operator.put('/billing/settings', { ...SETTINGS, ...change });

    expect(res.status).toBe(400);
    expect(
      billingSettingsResponseSchema.parse((await operator.get('/billing/settings')).body).settings
        .dueDays,
    ).toBe(10);
  });
});

describe('the issuing Organization', () => {
  const stateOf = async () =>
    billingSettingsResponseSchema.parse((await operator.get('/billing/settings')).body).issuer;

  it('is not configured when the API is not told the company’s RNC', async () => {
    const bare = buildTestApp();
    const ops = await operatorClient(bare.app, 'bare@billingsoft.net');

    expect(
      billingSettingsResponseSchema.parse((await ops.get('/billing/settings')).body).issuer,
    ).toEqual({
      state: 'not_configured',
      rnc: null,
      organization: null,
    });
  });

  it('is not found when no Organization has that RNC', async () => {
    expect(await stateOf()).toEqual({ state: 'not_found', rnc: ISSUER_RNC, organization: null });
  });

  it('is waiting for DGII’s production environment until the Organization is in it', async () => {
    const own = await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 1',
    });

    expect(await stateOf()).toMatchObject({
      state: 'not_production',
      organization: { id: String(own._id), razonSocial: 'BillingSoft' },
    });
    await Organization.updateOne({ _id: own._id }, { ambiente: 'ecf', isActive: false });
    expect((await stateOf()).state).toBe('inactive');
  });

  it('can issue from a test environment when development says so, and is otherwise held back', async () => {
    await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 1',
    });
    const resolve = (anyEnvironment: boolean) =>
      createIssuerResolver({
        rnc: ISSUER_RNC,
        anyEnvironment,
        logger: pino({ level: 'silent' }),
        now: clock.now,
      }).resolve();

    expect((await resolve(false)).issuer.state).toBe('not_production');
    // The environment no longer holds it back; what is left is the certificate.
    expect((await resolve(true)).issuer.state).toBe('no_certificate');
  });

  it('needs a certificate that signs, and is ready with one', async () => {
    const custody = createCertificateCustody({
      dataKeys,
      logger: pino({ level: 'silent' }),
      now: clock.now,
    });
    const own = await createIssuer(custody, new FakeDgii(), ISSUER_RNC);
    await Organization.updateOne({ _id: own.organizationId }, { ambiente: 'ecf' });

    expect((await stateOf()).state).toBe('ready');

    await Certificate.collection.updateMany(
      { organizationId: own.organizationId },
      { $set: { status: 'revoked' } },
    );
    expect((await stateOf()).state).toBe('no_certificate');
  });
});

describe('GET /api/platform/billing/overview', () => {
  async function charge(
    organizationId: Types.ObjectId,
    number: string,
    fields: Record<string, unknown>,
  ) {
    return BillingCharge.create({
      organizationId,
      number,
      period: '2026-10',
      lines: [{ kind: 'plan', description: 'Plan', amount: 100 }],
      subtotal: 100,
      tax: 'itbis18',
      itbis: 18,
      total: 118,
      paidAmount: 0,
      balance: 118,
      status: 'open',
      dueDate: '2026-11-23',
      createdBy: 'test',
      ...fields,
    });
  }

  it('is all zeros before anything has been charged', async () => {
    const overview = billingOverviewSchema.parse((await operator.get('/billing/overview')).body);

    expect(overview).toMatchObject({
      period: '2026-11',
      outstanding: { balance: 0, count: 0 },
      overdue: { balance: 0, count: 0 },
      collectedThisMonth: { amount: 0, count: 0 },
      ecf: { notIssued: 0, needAttention: 0 },
      issuer: { state: 'not_found' },
    });
  });

  it('adds up what is owed, what is overdue and what was collected this month', async () => {
    const org = new Types.ObjectId();
    await charge(org, 'COB-000001', { dueDate: '2026-11-10' });
    await charge(org, 'COB-000002', {
      period: '2026-09',
      dueDate: '2026-11-30',
      status: 'partial',
      balance: 50,
      paidAmount: 68,
    });
    await charge(org, 'COB-000003', {
      period: '2026-08',
      status: 'paid',
      balance: 0,
      paidAmount: 118,
    });
    await charge(org, 'COB-000004', { period: '2026-07', status: 'void', isCurrent: false });
    const paid = await BillingCharge.findOne({ number: 'COB-000003' });
    const payment = (amount: number, paidAt: string, fields: Record<string, unknown> = {}) =>
      BillingPayment.create({
        organizationId: org,
        chargeId: paid!._id,
        amount,
        paidAt: new Date(paidAt),
        method: 'cash',
        status: 'recorded',
        ...fields,
      });
    await payment(68, '2026-11-02T15:00:00Z');
    await payment(50, '2026-11-03T15:00:00Z');
    await payment(99, '2026-10-30T15:00:00Z');
    await payment(77, '2026-11-04T15:00:00Z', { status: 'reversed' });

    const overview = billingOverviewSchema.parse((await operator.get('/billing/overview')).body);

    // Owed: 118 (due 10 Nov, overdue) + 50 (due 30 Nov). A paid or void charge owes nothing.
    expect(overview.outstanding).toEqual({ balance: 168, count: 2 });
    expect(overview.overdue).toEqual({ balance: 118, count: 1 });
    // This month's, in Dominican time, and not a reversed one.
    expect(overview.collectedThisMonth).toEqual({ amount: 118, count: 2 });
    // Three payments are recorded and have no e-CF yet; the reversed one needs none.
    expect(overview.ecf.notIssued).toBe(3);
  });
});

const organizationOf = (res: { body: unknown }) =>
  z.object({ organization: billingOrganizationSchema }).parse(res.body).organization;

describe('the Organizations tab', () => {
  let rncs = 0;
  const organization = (plan: PlanId, fields: Record<string, unknown> = {}) =>
    Organization.create({
      razonSocial: `Hotel ${++rncs}`,
      rnc: String(131000300 + rncs),
      plan,
      address: 'Calle 1',
      ...fields,
    });

  beforeEach(() => {
    rncs = 0;
  });

  const list = async (query = '') =>
    billingOrganizationListResponseSchema.parse(
      (await operator.get(`/billing/organizations${query}`)).body,
    );

  it('lists each Organization with what it contracted, its discount and what it owes', async () => {
    const pro = await organization('pro', {
      discount: { kind: 'percent', value: 10 },
      billing: { email: 'cobros@example.com' },
    });
    await BillingCharge.create({
      organizationId: pro._id,
      number: 'COB-000001',
      period: '2026-10',
      lines: [{ kind: 'plan', description: 'Plan', amount: 100 }],
      subtotal: 100,
      tax: 'itbis18',
      itbis: 18,
      total: 118,
      paidAmount: 0,
      balance: 118,
      status: 'open',
      dueDate: '2026-11-23',
      createdBy: 'test',
    });

    const { items, total } = await list();

    expect(total).toBe(1);
    expect(items[0]).toEqual({
      id: String(pro._id),
      razonSocial: 'Hotel 1',
      rnc: '131000301',
      plan: 'pro',
      billingInterval: 'monthly',
      contractedPrice: 800,
      discount: { kind: 'percent', value: 10 },
      billingEmail: 'cobros@example.com',
      contactEmail: 'cobros@example.com',
      paused: false,
      manual: false,
      isActive: true,
      notCharged: 'card',
      access: 'locked',
      packs: 0,
      balance: 118,
    });
  });

  it('says why the monthly run does not charge one: it pays by card, a custom plan, a partner’s customer, or BillingSoft itself', async () => {
    const partner = await organization('partner');
    await organization('pro', { trialEndsAt: new Date('2026-12-01') });
    await organization('custom');
    await Organization.create({
      razonSocial: 'Cliente',
      rnc: '900000001',
      plan: 'pro',
      address: 'Calle 2',
      partnerId: partner._id,
      externalRef: 't1',
    });
    await Organization.create({
      razonSocial: 'BillingSoft',
      rnc: ISSUER_RNC,
      plan: 'partner',
      address: 'Calle 3',
    });
    await organization('pro');
    await organization('pro', { billing: { manual: true } });

    const { items } = await list();

    expect(
      Object.fromEntries(items.map((item) => [item.razonSocial, item.notCharged ?? null])),
    ).toEqual({
      'Hotel 1': null,
      // A trial pays by card, in advance, when it subscribes: no monthly charge either way.
      'Hotel 2': 'card',
      'Hotel 3': 'custom',
      Cliente: 'partner_customer',
      BillingSoft: 'issuer',
      'Hotel 4': 'card',
      'Hotel 5': null,
    });
  });

  it('lets an operator bill one by hand, and gives one time it did not pay for, with the reason', async () => {
    const pro = await organization('pro');
    const id = String(pro._id);

    const manual = await operator.patch(`/billing/organizations/${id}`, { manual: true });
    const manualOrganization = organizationOf(manual);
    expect(manualOrganization).toMatchObject({ manual: true });
    expect(manualOrganization.notCharged).toBeUndefined();
    expect(manualOrganization.access).toBeUndefined();
    expect((await operator.patch(`/billing/organizations/${id}`, { manual: false })).status).toBe(
      200,
    );

    const refused = await operator.post(`/billing/organizations/${id}/grant`, {
      days: 10,
      reason: 'x',
    });
    expect(refused.status).toBe(400);

    const granted = await operator.post(`/billing/organizations/${id}/grant`, {
      days: 10,
      reason: 'Cortesía por el fallo del 12',
    });
    expect(granted.status).toBe(200);
    expect(organizationOf(granted)).toMatchObject({
      access: 'active',
      paidThrough: '2026-11-23T04:00:00.000Z',
    });
    // Again: from the day it ends, not from today.
    const again = await operator.post(`/billing/organizations/${id}/grant`, {
      days: 5,
      reason: 'Cortesía adicional',
    });
    expect(organizationOf(again).paidThrough).toBe('2026-11-28T04:00:00.000Z');
    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.term_granted' })).toBe(2);

    // BillingSoft bills this one by hand: there is no paid term to extend.
    await operator.patch(`/billing/organizations/${id}`, { manual: true });
    expect(
      (await operator.post(`/billing/organizations/${id}/grant`, { days: 5, reason: 'Cortesía' }))
        .status,
    ).toBe(409);
  });

  it('searches by name or RNC, and pages by 25', async () => {
    for (let n = 0; n < 27; n++) await organization('essential');

    expect((await list()).items).toHaveLength(25);
    expect((await list('?page=2')).items).toHaveLength(2);
    expect((await list('?q=hotel 12')).total).toBe(1);
    expect((await list('?q=131000305')).items.map((item) => item.razonSocial)).toEqual(['Hotel 5']);
    expect((await list('?q=nadie')).total).toBe(0);
  });

  it('sets where charges go and pauses charging, recording what changed', async () => {
    const org = await organization('pro');

    const res = await operator.patch(`/billing/organizations/${String(org._id)}`, {
      billingEmail: 'Cobros@Example.com',
      paused: true,
    });

    expect(res.status).toBe(200);
    expect((res.body as { organization: unknown }).organization).toMatchObject({
      billingEmail: 'cobros@example.com',
      paused: true,
    });
    expect((await Organization.findById(org._id))!.billing).toMatchObject({
      email: 'cobros@example.com',
      paused: true,
    });
    const [event] = await PlatformAuditEvent.find({ action: 'organization.update' });
    expect(event).toMatchObject({
      organizationId: org._id,
      details: {
        billing: {
          billingEmail: { from: '', to: 'cobros@example.com' },
          paused: { from: false, to: true },
        },
      },
    });
  });

  it('takes the email and the pause away, and records nothing when nothing changes', async () => {
    const org = await organization('pro', {
      billing: { email: 'cobros@example.com', paused: true },
    });

    await operator.patch(`/billing/organizations/${String(org._id)}`, {
      billingEmail: '',
      paused: false,
    });
    await operator.patch(`/billing/organizations/${String(org._id)}`, {
      billingEmail: '',
      paused: false,
    });

    const stored = (await Organization.findById(org._id))!;
    expect(stored.billing?.email).toBeUndefined();
    expect(stored.billing?.paused).toBeUndefined();
    expect(await PlatformAuditEvent.countDocuments({ action: 'organization.update' })).toBe(1);
  });

  it.each([
    ['an email that is not one', { billingEmail: 'nope' }],
    ['an empty change', {}],
    ['another field', { plan: 'max' }],
  ])('refuses %s', async (_case, body) => {
    const org = await organization('pro');

    expect((await operator.patch(`/billing/organizations/${String(org._id)}`, body)).status).toBe(
      400,
    );
  });

  it('answers 404 for an Organization that does not exist', async () => {
    expect(
      (
        await operator.patch(`/billing/organizations/${String(new Types.ObjectId())}`, {
          paused: true,
        })
      ).status,
    ).toBe(404);
    expect((await operator.patch('/billing/organizations/nope', { paused: true })).status).toBe(
      404,
    );
  });
});

describe('who may use it', () => {
  it('is refused without an operator’s session', async () => {
    for (const path of ['/overview', '/settings', '/charges', '/organizations', '/plans']) {
      const res = await request(app).get(`/api/platform/billing${path}`).set(adminHeaders);
      expect(res.status, path).toBe(401);
    }
  });
});
