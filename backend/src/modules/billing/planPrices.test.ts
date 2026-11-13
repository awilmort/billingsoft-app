import { billingPlansResponseSchema, planCatalog } from '@billingsoft/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminHeaders, buildTestApp } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { currentPrice, currentPrices, listPlans, setPlanPrice } from './planPrices';

useTestDatabase();

const NOW = new Date('2026-11-13T15:00:00Z');

describe('the price list', () => {
  it('starts from the prices PLAN_TERMS publishes, with no history', async () => {
    expect(await currentPrices()).toEqual({ essential: 475, pro: 800, max: 1500, partner: 1500 });
    expect((await listPlans()).map((plan) => [plan.plan, plan.monthlyPrice, plan.history])).toEqual(
      [
        ['essential', 475, []],
        ['pro', 800, []],
        ['max', 1500, []],
        ['partner', 1500, []],
      ],
    );
  });

  it('changes a price, recording what it was and who changed it', async () => {
    const result = await setPlanPrice('pro', 950, 'ops@billingsoft.net', NOW);

    expect(result).toEqual({ changed: true, previous: 800 });
    expect(await currentPrice('pro')).toBe(950);
    const pro = (await listPlans()).find((plan) => plan.plan === 'pro')!;
    // The price it started from is part of its history, so the history is whole.
    expect(pro.history).toEqual([
      { previous: null, price: 800, changedAt: NOW.toISOString(), changedBy: 'system' },
      { previous: 800, price: 950, changedAt: NOW.toISOString(), changedBy: 'ops@billingsoft.net' },
    ]);
  });

  it('keeps adding to the history, without repeating the starting price', async () => {
    await setPlanPrice('pro', 950, 'a@billingsoft.net', NOW);
    await setPlanPrice('pro', 900, 'b@billingsoft.net', NOW);

    const pro = (await listPlans()).find((plan) => plan.plan === 'pro')!;
    expect(pro.history.map((change) => [change.previous, change.price, change.changedBy])).toEqual([
      [null, 800, 'system'],
      [800, 950, 'a@billingsoft.net'],
      [950, 900, 'b@billingsoft.net'],
    ]);
  });

  it('records nothing when the price is what it already is', async () => {
    expect(await setPlanPrice('max', 1500, 'ops@billingsoft.net', NOW)).toEqual({
      changed: false,
      previous: 1500,
    });
    expect((await listPlans()).every((plan) => plan.history.length === 0)).toBe(true);
  });

  it('prices only the plan it names', async () => {
    await setPlanPrice('essential', 500, 'ops@billingsoft.net', NOW);

    expect(await currentPrices()).toEqual({ essential: 500, pro: 800, max: 1500, partner: 1500 });
  });
});

describe('what an Organization contracts', () => {
  const contractOf = async (id: unknown) => (await Organization.findById(id))!.contract;

  it('locks the price of the day it subscribes: a later edit does not reach it', async () => {
    const org = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000001',
      plan: 'pro',
      address: 'Calle 1',
    });
    await setPlanPrice('pro', 950, 'ops@billingsoft.net', NOW);

    expect((await contractOf(org._id))!.monthlyPrice).toBe(800);
    // A new subscriber contracts the new price.
    const later = await Organization.create({
      razonSocial: 'Otro',
      rnc: '131000002',
      plan: 'pro',
      address: 'Calle 2',
    });
    expect((await contractOf(later._id))!.monthlyPrice).toBe(950);
  });

  it('takes the list price of the day it changes plan, and keeps the price when only the interval changes', async () => {
    const org = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000001',
      plan: 'essential',
      address: 'Calle 1',
    });
    await setPlanPrice('pro', 950, 'ops@billingsoft.net', NOW);

    const loaded = (await Organization.findById(org._id))!;
    loaded.plan = 'pro';
    await loaded.save();
    expect((await contractOf(org._id))!.monthlyPrice).toBe(950);

    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', NOW);
    const again = (await Organization.findById(org._id))!;
    again.billingInterval = 'annual';
    await again.save();
    expect((await contractOf(org._id))!.monthlyPrice).toBe(950);
  });

  it('restarts the term when the interval changes, and not when something else does', async () => {
    const org = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000001',
      plan: 'pro',
      address: 'Calle 1',
    });
    const first = (await contractOf(org._id))!.startedAt;

    const renamed = (await Organization.findById(org._id))!;
    renamed.razonSocial = 'Hotel Nuevo';
    await renamed.save();
    expect((await contractOf(org._id))!.startedAt).toEqual(first);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const annual = (await Organization.findById(org._id))!;
    annual.billingInterval = 'annual';
    await annual.save();
    expect((await contractOf(org._id))!.startedAt.getTime()).toBeGreaterThan(first.getTime());
  });

  describe('what a change leaves behind', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const on = (instant: string) => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(instant) });
    };
    const subscribe = (fields: Record<string, unknown> = {}) =>
      Organization.create({
        razonSocial: 'Hotel',
        rnc: '131000001',
        plan: 'essential',
        address: 'Calle 1',
        ...fields,
      });
    const previousOf = async (id: unknown) =>
      (await Organization.findById(id).lean())!.previousContracts;

    it('keeps the contract a plan change or an interval change ends, ended that day', async () => {
      on('2026-11-01T14:00:00Z');
      const org = await subscribe();
      on('2026-11-16T14:00:00Z');

      const changed = (await Organization.findById(org._id))!;
      changed.plan = 'pro';
      await changed.save();
      on('2026-12-02T14:00:00Z');
      const annual = (await Organization.findById(org._id))!;
      annual.billingInterval = 'annual';
      await annual.save();

      expect(await previousOf(org._id)).toEqual([
        {
          plan: 'essential',
          billingInterval: 'monthly',
          monthlyPrice: 475,
          startedAt: new Date('2026-11-01T14:00:00Z'),
          endedAt: new Date('2026-11-16T14:00:00Z'),
        },
        {
          plan: 'pro',
          billingInterval: 'monthly',
          monthlyPrice: 800,
          startedAt: new Date('2026-11-16T14:00:00Z'),
          endedAt: new Date('2026-12-02T14:00:00Z'),
        },
      ]);
      expect((await contractOf(org._id))!.startedAt).toEqual(new Date('2026-12-02T14:00:00Z'));
    });

    it('keeps the price a term contracted, whatever the list says by then', async () => {
      on('2026-11-01T14:00:00Z');
      const org = await subscribe();
      await setPlanPrice('essential', 600, 'ops@billingsoft.net', NOW);
      on('2026-11-16T14:00:00Z');

      const changed = (await Organization.findById(org._id))!;
      changed.plan = 'pro';
      await changed.save();

      expect((await previousOf(org._id))[0]!.monthlyPrice).toBe(475);
    });

    it('keeps nothing when something else changes', async () => {
      const org = await subscribe();

      const renamed = (await Organization.findById(org._id))!;
      renamed.razonSocial = 'Hotel Nuevo';
      await renamed.save();

      expect(await previousOf(org._id)).toEqual([]);
    });

    it('keeps the term of a plan that moves to a custom one, and nothing of a custom one', async () => {
      on('2026-11-01T14:00:00Z');
      const org = await subscribe();
      on('2026-11-10T14:00:00Z');
      const custom = (await Organization.findById(org._id))!;
      custom.plan = 'custom';
      await custom.save();
      expect(await previousOf(org._id)).toHaveLength(1);

      const priced = (await Organization.findById(org._id))!;
      priced.plan = 'pro';
      await priced.save();
      // The custom plan was quoted, not charged: there is nothing to keep of it.
      expect(await previousOf(org._id)).toHaveLength(1);
    });

    it('keeps nothing of a trial, which is not charged, and begins the subscription when it ends', async () => {
      on('2026-11-01T14:00:00Z');
      const org = await subscribe({ trialEndsAt: new Date('2026-11-16T14:00:00Z') });
      await setPlanPrice('essential', 600, 'ops@billingsoft.net', NOW);
      on('2026-11-05T14:00:00Z');
      const choosing = (await Organization.findById(org._id))!;
      choosing.plan = 'pro';
      await choosing.save();
      expect(await previousOf(org._id)).toEqual([]);

      on('2026-11-14T14:00:00Z');
      const ending = (await Organization.findById(org._id))!;
      ending.set('trialEndsAt', undefined);
      await ending.save();

      expect(await previousOf(org._id)).toEqual([]);
      // The price it chose on 5 November, and billing from the day the trial ended.
      expect(await contractOf(org._id)).toMatchObject({
        monthlyPrice: 800,
        startedAt: new Date('2026-11-14T14:00:00Z'),
      });
    });
  });

  it('has no contract on a custom plan, which is quoted, and drops it when it moves there', async () => {
    const org = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000001',
      plan: 'custom',
      address: 'Calle 1',
    });
    expect(await contractOf(org._id)).toBeUndefined();

    const loaded = (await Organization.findById(org._id))!;
    loaded.plan = 'pro';
    await loaded.save();
    expect(await contractOf(org._id)).toBeDefined();
    loaded.plan = 'custom';
    await loaded.save();
    expect(await contractOf(org._id)).toBeUndefined();
  });
});

describe('/api/platform/billing/plans', () => {
  let app: Express;
  let operator: OperatorClient;

  beforeEach(async () => {
    ({ app } = buildTestApp());
    operator = await operatorClient(app);
  });

  it('lists every plan with its price, what it includes and its history', async () => {
    const res = await operator.get('/billing/plans');

    expect(res.status).toBe(200);
    const { plans } = billingPlansResponseSchema.parse(res.body);
    expect(
      plans.map((plan) => [plan.plan, plan.monthlyPrice, plan.users, plan.transactions]),
    ).toEqual([
      ['essential', 475, 1, 300],
      ['pro', 800, 3, 1000],
      ['max', 1500, 5, 3000],
      ['partner', 1500, 5, 3000],
    ]);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('edits a price, answers the list, and audits who changed what', async () => {
    const res = await operator.put('/billing/plans/pro', { monthlyPrice: 950 });

    expect(res.status).toBe(200);
    const pro = billingPlansResponseSchema.parse(res.body).plans.find((p) => p.plan === 'pro')!;
    expect(pro.monthlyPrice).toBe(950);
    expect(pro.history.at(-1)).toMatchObject({
      previous: 800,
      price: 950,
      changedBy: operator.email,
    });
    const [event] = await PlatformAuditEvent.find({ action: 'billing.plan_price_changed' });
    expect(event).toMatchObject({
      actorId: operator.operatorId,
      details: { plan: 'pro', from: 800, to: 950 },
    });
  });

  it('audits nothing when the price does not change', async () => {
    await operator.put('/billing/plans/pro', { monthlyPrice: 800 });

    expect(await PlatformAuditEvent.countDocuments({ action: 'billing.plan_price_changed' })).toBe(
      0,
    );
  });

  it.each([
    ['a negative price', { monthlyPrice: -1 }],
    ['a price out of range', { monthlyPrice: 10_000_001 }],
    ['a price with more than two decimals', { monthlyPrice: 99.999 }],
    ['text', { monthlyPrice: 'mucho' }],
    ['no price', {}],
    ['another field', { monthlyPrice: 900, users: 10 }],
  ])('refuses %s', async (_case, body) => {
    expect((await operator.put('/billing/plans/pro', body)).status).toBe(400);
    expect((await listPlans()).find((plan) => plan.plan === 'pro')!.monthlyPrice).toBe(800);
  });

  it('answers 404 for a plan that does not exist, and custom is not one: it has no price', async () => {
    expect((await operator.put('/billing/plans/gold', { monthlyPrice: 10 })).status).toBe(404);
    expect((await operator.put('/billing/plans/custom', { monthlyPrice: 10 })).status).toBe(404);
  });

  it('is for operators only: without a session it is refused', async () => {
    const asAnonymous = (req: request.Test) => req.set(adminHeaders);

    expect((await asAnonymous(request(app).get('/api/platform/billing/plans'))).status).toBe(401);
    expect(
      (
        await asAnonymous(request(app).put('/api/platform/billing/plans/pro')).send({
          monthlyPrice: 1,
        })
      ).status,
    ).toBe(401);
    expect((await listPlans()).find((plan) => plan.plan === 'pro')!.monthlyPrice).toBe(800);
  });
});

describe('the catalog partners and the pricing page read', () => {
  it('follows the price list: an edit changes the retail price and what a partner pays', async () => {
    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', NOW);

    const pro = planCatalog(await currentPrices()).plans.find((plan) => plan.id === 'pro')!;

    expect(pro.price.monthly).toBe(1000);
    expect(pro.partnerPrice.monthly).toBe(700);
    expect(pro.overageUnitPrice).toBe(3);
  });
});
