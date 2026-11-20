import {
  apiErrorBodySchema,
  issueDocumentResponseSchema,
  planCatalog,
  plansResponseSchema,
  subscriptionResponseSchema,
  type PlanId,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders } from '../../../test/app';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createRole, createUser } from '../../../test/fixtures';
import { AuditEvent } from '../audit/auditEvent.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import request from 'supertest';

useTestDatabase();

let context: BillingTestApp;
let app: Express;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let customerId: string;

beforeEach(async () => {
  context = billingTestApp();
  ({ app } = context);
  ({ organizationId, admin, customerId } = await billingOrganization(context, '131000001'));
});

/**
 * Puts the Organization on `plan`, billed by hand in arrears (what most of this file is about: a
 * calendar month, extras issued and charged afterwards). An Organization BillingSoft charges by
 * card, in advance, is `prepaid` (its own describe, below).
 */
const setPlan = (plan: PlanId, extra: Record<string, unknown> = {}) =>
  Organization.updateOne({ _id: organizationId }, { plan, 'billing.manual': true, ...extra });

/** The Organization on `plan`, charged by card in advance. */
const setPrepaid = (plan: PlanId, extra: Record<string, unknown> = {}) =>
  Organization.updateOne({ _id: organizationId }, { plan, ...extra });

const subscription = async (as = admin) =>
  subscriptionResponseSchema.parse((await as.get('/subscription')).body).subscription;

const issue = async () => {
  const res = await admin.post('/invoices', {
    type: '31',
    customerId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ name: 'Servicio', kind: 'service', quantity: '1', unitPrice: '100', tax: 'itbis18' }],
  });
  expect(res.status).toBe(201);
  const { id } = issueDocumentResponseSchema.parse(res.body).document;
  // Only what is issued to production counts. These Organizations are not production issuers (that
  // needs DGII's certification), so what they issue is marked as production once stored.
  await EcfDocument.collection.updateOne(
    { _id: new Types.ObjectId(id) },
    { $set: { environment: 'ecf' } },
  );
  return id;
};

let seeded = 0;
/** `count` more documents of the Organization, copies of `documentId` issued on `issuedOn`. */
const seedDocuments = (
  documentId: string,
  count: number,
  issuedOn?: string,
  overrides: Record<string, unknown> = {},
) =>
  runWithTenant(organizationId, async () => {
    const { _id, ...original } = (await EcfDocument.findById(documentId).lean())!;
    void _id;
    await EcfDocument.insertMany(
      Array.from({ length: count }, () => ({
        ...original,
        encf: `E31${String(9_000_000_000 + ++seeded)}`,
        ...(issuedOn && { issuedOn }),
        ...overrides,
      })),
    );
  });

describe('GET /api/subscription', () => {
  it('reports the plan, the month and what has been used of it', async () => {
    await setPlan('essential');
    await issue();
    await issue();

    const current = await subscription();

    expect(current).toMatchObject({
      plan: 'essential',
      billingInterval: 'monthly',
      status: 'active',
      billedBy: 'billingsoft',
      // 22 October 2026 in Dominican time: October, whole.
      period: { start: '2026-10-01T04:00:00.000Z', end: '2026-11-01T04:00:00.000Z' },
      users: { used: 1, limit: 1 },
      transactions: {
        used: 2,
        included: 300,
        extra: 0,
        overageUnitPrice: 4.75,
        overageAmount: 0,
      },
    });
    expect(current.trialEndsAt).toBeUndefined();
  });

  it('reports what the plan costs for its billing interval', async () => {
    await setPlan('pro');
    expect((await subscription()).charge).toEqual({ price: 800, discountAmount: 0, total: 800 });
    expect((await subscription()).discount).toBeUndefined();

    await setPlan('pro', { billingInterval: 'annual' });
    expect((await subscription()).charge).toEqual({
      price: 8640,
      discountAmount: 0,
      total: 8640,
    });
  });

  it.each([
    [
      { kind: 'percent', value: 25 },
      { price: 800, discountAmount: 200, total: 600 },
    ],
    [
      { kind: 'amount', value: 150 },
      { price: 800, discountAmount: 150, total: 650 },
    ],
  ] as const)('takes the discount %o off the plan’s price', async (discount, charge) => {
    await setPlan('pro', { discount });

    expect(await subscription()).toMatchObject({ discount, charge });
  });

  it('applies the discount to the plan’s price and never to the extra transactions', async () => {
    await setPlan('essential', { discount: { kind: 'percent', value: 50 } });
    const first = await issue();
    await seedDocuments(first, 301);

    expect((await subscription()).transactions).toMatchObject({
      extra: 2,
      overageUnitPrice: 4.75,
      overageAmount: 9.5,
    });
  });

  it('keeps the discount when the Organization changes its own plan', async () => {
    await setPlan('essential', { discount: { kind: 'percent', value: 10 } });

    const res = await admin.patch('/subscription', { plan: 'pro' });

    expect(res.status).toBe(200);
    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      plan: 'pro',
      discount: { kind: 'percent', value: 10 },
      charge: { price: 800, discountAmount: 80, total: 720 },
    });
  });

  it('charges nothing, never less, when a discount in pesos is more than the plan’s price', async () => {
    await setPlan('essential', { discount: { kind: 'amount', value: 600 } });

    expect((await subscription()).charge).toEqual({ price: 475, discountAmount: 475, total: 0 });
  });

  it('has no charge to work out on a custom plan', async () => {
    await setPlan('custom');

    expect((await subscription()).charge).toBeNull();
  });

  it('counts the documents of this month only, whatever DGII answered', async () => {
    await setPlan('essential');
    const first = await issue();
    await runWithTenant(organizationId, () =>
      EcfDocument.updateOne({ _id: first }, { status: 'rejected' }),
    );
    await issue();
    await seedDocuments(first, 1, '2026-09-30');
    await seedDocuments(first, 1, '2026-11-01');

    expect((await subscription()).transactions.used).toBe(2);
  });

  it.each(['testecf', 'certecf'] as const)(
    'does not count what is issued to the %s environment: it has no legal value',
    async (environment) => {
      await setPlan('essential');
      const first = await issue();
      await seedDocuments(first, 400, undefined, { environment });

      // The 400 are neither used nor charged as extra; the one issued to production is.
      expect((await subscription()).transactions).toMatchObject({
        used: 1,
        included: 300,
        extra: 0,
        overageAmount: 0,
      });
    },
  );

  it('counts a production document whichever environment the Organization is in now', async () => {
    await setPlan('essential');
    await issue();
    // Fixed with the document: moving the Organization elsewhere does not change what it issued.
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });

    expect((await subscription()).transactions.used).toBe(1);
  });

  it('keeps counting past the plan’s transactions and prices the extra ones, never blocking', async () => {
    await setPlan('essential');
    const first = await issue();
    await seedDocuments(first, 298);
    await issue();
    expect((await subscription()).transactions).toMatchObject({ used: 300, extra: 0 });

    await issue();
    await issue();

    expect((await subscription()).transactions).toMatchObject({
      used: 302,
      included: 300,
      extra: 2,
      overageUnitPrice: 4.75,
      overageAmount: 9.5,
    });
  });

  it('is unlimited on a custom plan, with no price to charge', async () => {
    await setPlan('custom');
    await issue();

    expect(await subscription()).toMatchObject({
      plan: 'custom',
      users: { used: 1, limit: null },
      transactions: {
        used: 1,
        included: null,
        extra: 0,
        overageUnitPrice: null,
        overageAmount: null,
      },
    });
  });

  it.each([
    ['is a trial until its end', '2026-11-06T14:05:09.000Z', 'trial'],
    // Billed by hand, an Organization is never locked: its operator chases it.
    ['has expired after its end', '2026-10-21T14:05:09.000Z', 'active'],
  ])('%s', async (_case, endsAt, status) => {
    await setPlan('pro', { trialEndsAt: new Date(endsAt) });

    expect(await subscription()).toMatchObject({ status, trialEndsAt: endsAt });
  });

  it('names the partner as the one who charges a customer it provisioned', async () => {
    const partner = await billingOrganization(context, '131000002');
    await setPlan('pro');
    await Organization.updateOne(
      { _id: organizationId },
      { partnerId: partner.organizationId, externalRef: 't1' },
      { overwriteImmutable: true },
    );

    expect((await subscription()).billedBy).toBe('partner');
  });

  describe('for a partner’s customer', () => {
    /** Makes the Organization a customer of a partner, on `plan` (`partnerId` is immutable). */
    const provisionedBy = async (plan: PlanId, extra: Record<string, unknown> = {}) => {
      const partner = await billingOrganization(context, '131000002');
      await Organization.updateOne(
        { _id: organizationId },
        { plan, partnerId: partner.organizationId, externalRef: 't1', ...extra },
        { overwriteImmutable: true },
      );
    };

    it.each([
      ['essential', { price: 475, discountAmount: 142.5, total: 332.5 }],
      ['pro', { price: 800, discountAmount: 240, total: 560 }],
      ['max', { price: 1500, discountAmount: 450, total: 1050 }],
    ] as const)('charges the %s plan to the partner at 30% below retail', async (plan, charge) => {
      await provisionedBy(plan);

      expect(await subscription()).toMatchObject({
        billedBy: 'partner',
        discount: { kind: 'percent', value: 30 },
        charge,
      });
    });

    it('takes the 30% off the year, the annual saving already taken', async () => {
      await provisionedBy('pro', { billingInterval: 'annual' });

      expect((await subscription()).charge).toEqual({
        price: 8640,
        discountAmount: 2592,
        total: 6048,
      });
    });

    it('does not discount the extra transactions, which cost what they do at retail', async () => {
      await provisionedBy('essential');
      await seedDocuments(await issue(), 301);

      expect((await subscription()).transactions).toMatchObject({
        extra: 2,
        overageUnitPrice: 4.75,
        overageAmount: 9.5,
      });
    });

    it('ignores a discount left on the Organization: the wholesale price is the only one', async () => {
      await provisionedBy('pro', { discount: { kind: 'percent', value: 50 } });

      expect((await subscription()).charge).toEqual({
        price: 800,
        discountAmount: 240,
        total: 560,
      });
    });
  });

  describe('on the partner plan', () => {
    it('charges the platform fee, with a Max-sized allowance for the partner’s own use', async () => {
      await setPlan('partner');

      expect(await subscription()).toMatchObject({
        plan: 'partner',
        billedBy: 'billingsoft',
        charge: { price: 1500, discountAmount: 0, total: 1500 },
        users: { limit: 5 },
        transactions: { included: 3000, overageUnitPrice: 1.5 },
      });
    });

    it('charges a year up front less the annual saving', async () => {
      await setPlan('partner', { billingInterval: 'annual' });

      expect((await subscription()).charge).toEqual({
        price: 16200,
        discountAmount: 0,
        total: 16200,
      });
    });

    it('takes an operator’s discount off the fee', async () => {
      await setPlan('partner', { discount: { kind: 'percent', value: 40 } });

      expect((await subscription()).charge).toEqual({
        price: 1500,
        discountAmount: 600,
        total: 900,
      });
    });
  });

  it('is for those who manage the Organization’s settings', async () => {
    const accountant = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    expect((await accountant.get('/subscription')).status).toBe(403);
  });
});

describe('the users a plan includes', () => {
  let roles = 0;

  /** A member of the Organization, active, by way of the fixtures (not the invitation). */
  const colleague = async () => {
    const n = ++roles;
    const userId = await createUser(`colega${n}@example.com`);
    await addMembership(userId, organizationId, await createRole(organizationId, `rol${n}`, []));
    return String(userId);
  };

  const invitation = async () => {
    const n = ++roles;
    return {
      name: 'Nuevo',
      email: `nuevo${n}@example.com`,
      roleId: String(await createRole(organizationId, `rol${n}`, ['billing.invoices.view'])),
    };
  };

  const activeUsers = () =>
    OrganizationMembership.countDocuments({ organizationId, isActive: true });

  it('refuses to invite beyond them, saying what the plan includes', async () => {
    await setPlan('essential');

    const res = await admin.post('/users', await invitation());

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.message).toBe(
      'Su plan incluye 1 usuario, y ya los está usando. Desactive a alguien o cambie de plan.',
    );
    expect(await activeUsers()).toBe(1);
  });

  /** Invites a new person and has them accept, as they would from the e-mail: the status of that. */
  const joins = async () => {
    const body = await invitation();
    const sent = await admin.post('/users', body);
    if (sent.status !== 201) return sent.status;
    const accepted = await request(app)
      .post('/api/auth/invitation/accept')
      .set(browserHeaders)
      .send({
        token: context.outbox.latestTokenFor(body.email),
        newPassword: 'a long enough password',
      });
    return accepted.status;
  };

  it('lets people in up to the plan’s users, not one more: a seat is taken on accepting', async () => {
    await setPlan('pro');

    expect(await joins()).toBe(204);
    expect(await joins()).toBe(204);
    // With every seat taken, inviting another is refused at once, saying what the plan includes.
    const over = await admin.post('/users', await invitation());

    expect(over.status).toBe(409);
    expect(apiErrorBodySchema.parse(over.body).error.message).toContain('3 usuarios');
    expect(await activeUsers()).toBe(3);
  });

  it('refuses an acceptance that finds the seats taken meanwhile, leaving the invitation waiting', async () => {
    await setPlan('pro');
    const body = await invitation();
    expect((await admin.post('/users', body)).status).toBe(201);
    const token = context.outbox.latestTokenFor(body.email);
    await colleague();
    await colleague();

    const accepted = await request(app)
      .post('/api/auth/invitation/accept')
      .set(browserHeaders)
      .send({ token, newPassword: 'a long enough password' });

    expect(accepted.status).toBe(409);
    expect(apiErrorBodySchema.parse(accepted.body).error.message).toContain('3 usuarios');
    expect(await activeUsers()).toBe(3);
  });

  it('counts only active users: deactivating one frees a seat, reactivating needs one', async () => {
    await setPlan('pro');
    const first = await colleague();
    const second = await colleague();
    await admin.patch(`/users/${first}`, { isActive: false });
    expect(await joins()).toBe(204);

    expect((await admin.patch(`/users/${first}`, { isActive: true })).status).toBe(409);
    expect(await activeUsers()).toBe(3);

    await admin.patch(`/users/${second}`, { isActive: false });
    expect((await admin.patch(`/users/${first}`, { isActive: true })).status).toBe(200);
  });

  it('does not stop a role change when the seats are all taken', async () => {
    await setPlan('essential');
    // Over the plan already (an operator downgraded it): nothing is taken away.
    const member = await colleague();
    const role = String(await createRole(organizationId, 'otro', []));

    expect((await admin.patch(`/users/${member}`, { roleId: role })).status).toBe(200);
  });

  it('does not limit a custom plan', async () => {
    await setPlan('custom');
    for (let n = 0; n < 8; n++) {
      expect((await admin.post('/users', await invitation())).status).toBe(201);
    }
  });

  it('allows more users once a larger plan is chosen', async () => {
    await setPlan('essential');
    expect((await admin.post('/users', await invitation())).status).toBe(409);

    await setPlan('max');

    expect((await admin.post('/users', await invitation())).status).toBe(201);
  });
});

describe('GET /v1/plans and GET /v1/subscription', () => {
  let key: string;

  beforeEach(async () => {
    const res = await admin.post('/api-keys', { name: 'Pilloto' });
    key = (res.body as { key: string }).key;
  });

  const v1 = (path: string) => request(app).get(`/v1${path}`).set('Authorization', `Bearer ${key}`);

  it('lists the plans with their current prices', async () => {
    const res = await v1('/plans');

    expect(res.status).toBe(200);
    expect(plansResponseSchema.parse(res.body)).toEqual(planCatalog());
  });

  it('needs an API key', async () => {
    expect((await request(app).get('/v1/plans')).status).toBe(401);
  });

  it('reports the subscription of the key’s Organization', async () => {
    await setPlan('partner');
    await issue();

    const res = await v1('/subscription');

    expect(res.status).toBe(200);
    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      plan: 'partner',
      users: { limit: 5 },
      transactions: { used: 1, included: 3000, overageUnitPrice: 1.5 },
    });
  });
});

describe('API access', () => {
  it('is not part of the Esencial plan: the dashboard offers no keys and no webhook', async () => {
    await setPlan('essential');

    for (const res of [
      await admin.get('/api-keys'),
      await admin.post('/api-keys', { name: 'ERP' }),
      await admin.get('/webhook'),
      await admin.put('/webhook', { url: 'https://8.8.8.8/hook' }),
    ]) {
      expect(res.status).toBe(403);
      expect(apiErrorBodySchema.parse(res.body).error.message).toBe(
        'Su plan no incluye acceso por API.',
      );
    }
  });

  it.each(['pro', 'max', 'partner', 'custom'] as const)(
    'is there for the %s plan: keys and a webhook',
    async (plan) => {
      await setPlan(plan);

      expect((await admin.get('/api-keys')).status).toBe(200);
      expect((await admin.post('/api-keys', { name: 'ERP' })).status).toBe(201);
      expect((await admin.get('/webhook')).status).toBe(200);
    },
  );

  it('is cut off for a key whose Organization moves to a plan without it', async () => {
    const created = await admin.post('/api-keys', { name: 'ERP' });
    const key = (created.body as { key: string }).key;
    const get = () => request(app).get('/v1/config/test').set('Authorization', `Bearer ${key}`);
    expect((await get()).status).toBe(200);

    await setPlan('essential');

    expect((await get()).status).toBe(403);
  });
});

describe('PATCH /api/subscription', () => {
  const change = (body: object, as = admin) => as.patch('/subscription', body);

  beforeEach(async () => {
    await setPlan('essential');
    // A first admin and nobody else: the plan's one user.
  });

  it('changes the plan at once and answers the subscription with it', async () => {
    const res = await change({ plan: 'max' });

    expect(res.status).toBe(200);
    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      plan: 'max',
      users: { used: 1, limit: 5 },
      transactions: { included: 3000, overageUnitPrice: 1.5 },
    });
    expect((await Organization.findById(organizationId))!.plan).toBe('max');
  });

  it('changes the billing interval, alone or with the plan', async () => {
    expect(
      subscriptionResponseSchema.parse((await change({ billingInterval: 'annual' })).body)
        .subscription,
    ).toMatchObject({ plan: 'essential', billingInterval: 'annual' });

    const both = await change({ plan: 'pro', billingInterval: 'monthly' });
    expect(subscriptionResponseSchema.parse(both.body).subscription).toMatchObject({
      plan: 'pro',
      billingInterval: 'monthly',
    });
  });

  it('records who changed what, and nothing when nothing changed', async () => {
    await change({ plan: 'pro', billingInterval: 'annual' });
    await change({ plan: 'pro' });

    const events = await runWithTenant(organizationId, () =>
      AuditEvent.find({ action: 'subscription.changed' }).lean(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: `user:${admin.userId}`,
      details: {
        plan: { from: 'essential', to: 'pro' },
        billingInterval: { from: 'monthly', to: 'annual' },
      },
    });
  });

  it('keeps a trial running when the plan changes', async () => {
    await setPlan('essential', { trialEndsAt: new Date('2026-11-06T14:05:09.000Z') });

    const res = await change({ plan: 'pro' });

    expect(subscriptionResponseSchema.parse(res.body).subscription).toMatchObject({
      plan: 'pro',
      status: 'trial',
    });
  });

  it('refuses a plan with fewer users than the Organization has active, changing nothing', async () => {
    await setPlan('max');
    for (const n of [1, 2, 3]) {
      const userId = await createUser(`colega${n}@example.com`);
      await addMembership(userId, organizationId, await createRole(organizationId, `r${n}`, []));
    }

    const res = await change({ plan: 'pro' });

    expect(res.status).toBe(409);
    const error = apiErrorBodySchema.parse(res.body).error;
    expect(error.message).toBe(
      'Tiene 4 usuarios activos y ese plan incluye 3. Desactive usuarios antes de cambiar.',
    );
    expect(error.fields).toHaveProperty('plan');
    expect((await Organization.findById(organizationId))!.plan).toBe('max');
  });

  it('lets the interval change even when the plan’s users are over', async () => {
    await setPlan('essential');
    await addMembership(
      await createUser('otro@example.com'),
      organizationId,
      await createRole(organizationId, 'otro', []),
    );

    expect((await change({ billingInterval: 'annual' })).status).toBe(200);
  });

  it('is not for an Organization whose plan its partner manages', async () => {
    const partner = await billingOrganization(context, '131000002');
    await Organization.updateOne(
      { _id: organizationId },
      { partnerId: partner.organizationId, externalRef: 't1' },
      { overwriteImmutable: true },
    );

    const res = await change({ plan: 'max' });

    expect(res.status).toBe(403);
    expect(apiErrorBodySchema.parse(res.body).error.message).toBe(
      'Su plan lo gestiona su proveedor.',
    );
    expect((await Organization.findById(organizationId))!.plan).toBe('essential');
  });

  it('is not for a custom plan, which is negotiated', async () => {
    await setPlan('custom');

    const res = await change({ plan: 'pro' });

    expect(res.status).toBe(403);
    expect((await Organization.findById(organizationId))!.plan).toBe('custom');
  });

  it('is not for the partner plan, which BillingSoft assigns', async () => {
    await setPlan('partner');

    const res = await change({ plan: 'pro' });

    expect(res.status).toBe(403);
    expect(apiErrorBodySchema.parse(res.body).error.message).toBe(
      'Su plan es de socio: escríbanos para cambiarlo.',
    );
    expect((await Organization.findById(organizationId))!.plan).toBe('partner');
  });

  it.each([
    ['custom, which cannot be chosen', { plan: 'custom' }],
    ['the partner plan, which cannot be chosen', { plan: 'partner' }],
    ['a plan outside the catalog', { plan: 'standard' }],
    ['an unknown interval', { billingInterval: 'weekly' }],
    ['an empty change', {}],
    ['a field it may not change', { plan: 'pro', trialEndsAt: null }],
  ])('refuses %s', async (_case, body) => {
    expect((await change(body)).status).toBe(400);
    expect((await Organization.findById(organizationId))!.plan).toBe('essential');
  });

  it('needs the permission to manage the subscription', async () => {
    const settingsOnly = await dashboardUser(app, organizationId, ['billing.settings.manage']);

    expect((await change({ plan: 'pro' }, settingsOnly)).status).toBe(403);
    expect((await settingsOnly.get('/subscription')).status).toBe(403);
    expect((await Organization.findById(organizationId))!.plan).toBe('essential');
  });
});

describe('GET /api/subscription of an Organization charged by card, in advance', () => {
  const TERM = {
    anchorAt: new Date('2026-10-10T04:00:00Z'),
    periodMonths: 1,
    periods: 1,
    paidThrough: new Date('2026-11-10T04:00:00Z'),
  };

  it('is a trial until its end, then locked until it pays', async () => {
    await setPrepaid('pro', { trialEndsAt: new Date('2026-11-06T14:05:09.000Z') });
    expect(await subscription()).toMatchObject({ prepaid: true, status: 'trial', term: null });

    await setPrepaid('pro', { trialEndsAt: new Date('2026-10-21T14:05:09.000Z') });
    expect(await subscription()).toMatchObject({
      status: 'locked',
      lockedReason: 'trial_ended',
    });
  });

  it('limits its trial to 20 documents in production, whatever the plan includes', async () => {
    await setPrepaid('max', { trialEndsAt: new Date('2026-11-06T14:05:09.000Z') });

    expect((await subscription()).transactions.included).toBe(20);

    await setPrepaid('max', { term: TERM });
    expect((await subscription()).transactions.included).toBe(3000);
  });

  it('reports the term it paid for, and counts its transactions from the day it paid', async () => {
    await setPrepaid('essential', { term: TERM, packBalance: 40 });
    const id = await issue();
    await seedDocuments(id, 1, '2026-10-05'); // before the term's period: not counted
    await seedDocuments(id, 1, '2026-10-12');

    const current = await subscription();

    expect(current).toMatchObject({
      status: 'active',
      term: {
        start: '2026-10-10T04:00:00.000Z',
        end: '2026-11-10T04:00:00.000Z',
        periodMonths: 1,
      },
      // 10 October to 10 November, from the day it paid: not the calendar month.
      period: { start: '2026-10-10T04:00:00.000Z', end: '2026-11-10T04:00:00.000Z' },
      transactions: { used: 2, included: 300, extra: 0, overageAmount: 0, packs: 40 },
    });
    expect(current.transactions.overageUnitPrice).toBe(4.75);
  });

  it('is in grace for a few days after the term, then locked', async () => {
    await setPrepaid('pro', { term: TERM });
    context.clock.advance(20 * 24 * 60 * 60_000); // 11 November
    const inGrace = await dashboardUser(app, organizationId, ['billing.access']);
    expect(await subscription(inGrace)).toMatchObject({
      status: 'grace',
      graceEndsAt: '2026-11-13T04:00:00.000Z',
    });

    context.clock.advance(3 * 24 * 60 * 60_000);
    const later = await dashboardUser(app, organizationId, ['billing.access']);
    expect(await subscription(later)).toMatchObject({
      status: 'locked',
      lockedReason: 'payment_required',
    });
  });

  it('asks for the terms until they are accepted, then not again', async () => {
    await setPrepaid('pro', { trialEndsAt: new Date('2026-11-06T14:05:09.000Z') });
    expect((await subscription()).termsAccepted).toBe(false);

    const res = await admin.post('/subscription/terms', { acceptTerms: true });

    expect(res.status).toBe(204);
    expect((await subscription()).termsAccepted).toBe(true);
    const refused = await admin.post('/subscription/terms', {});
    expect(refused.status).toBe(400);
  });

  it('is not a prepaid Organization when it is a partner’s customer, a custom plan or billed by hand', async () => {
    await setPrepaid('custom');
    expect((await subscription()).prepaid).toBe(false);
    await setPlan('pro');
    expect((await subscription()).prepaid).toBe(false);
  });

  it('does not let it change plan once it has paid: it subscribes to the new one', async () => {
    await setPrepaid('pro', { term: TERM });

    const res = await admin.patch('/subscription', { plan: 'max' });

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.message).toContain('suscríbase al plan');
  });

  it('lets it change plan freely before it has paid', async () => {
    await setPrepaid('pro', { trialEndsAt: new Date('2026-11-06T14:05:09.000Z') });

    const res = await admin.patch('/subscription', { plan: 'max' });

    expect(res.status).toBe(200);
    expect((await subscription()).plan).toBe('max');
  });
});
