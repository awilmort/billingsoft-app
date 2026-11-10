import { describe, expect, it } from 'vitest';
import {
  overageAmountOf,
  overageUnitPriceOf,
  planCatalog,
  planChargeOf,
  planDiscountSchema,
  PLAN_TERMS,
  priceOf,
  termsOf,
} from './plans';

describe('plan terms', () => {
  it('are the published plans', () => {
    expect(PLAN_TERMS).toEqual({
      essential: { users: 1, transactions: 300, monthlyPrice: 475 },
      pro: { users: 3, transactions: 1000, monthlyPrice: 800 },
      max: { users: 5, transactions: 3000, monthlyPrice: 1500 },
    });
  });

  it('leave a custom plan without terms: its limits are negotiated, not enforced', () => {
    expect(termsOf('custom')).toBeUndefined();
    expect(termsOf('pro')).toEqual(PLAN_TERMS.pro);
  });
});

describe('priceOf', () => {
  it.each([
    ['essential', 475, 5130],
    ['pro', 800, 8640],
    ['max', 1500, 16200],
  ] as const)(
    'charges %s %i a month, or %i a year: twelve months less 10%%',
    (plan, monthly, annual) => {
      expect(priceOf(plan, 'monthly')).toBe(monthly);
      expect(priceOf(plan, 'annual')).toBe(annual);
      expect(annual).toBe(monthly * 12 * 0.9);
    },
  );
});

describe('overage', () => {
  it.each([
    ['essential', 4.75],
    ['pro', 2.4],
    ['max', 1.5],
  ] as const)('prices an extra %s transaction at three times its own: %f', (plan, unit) => {
    expect(overageUnitPriceOf(plan)).toBe(unit);
  });

  it('charges the unit price for each extra transaction', () => {
    expect(overageAmountOf('essential', 10)).toBe(47.5);
    expect(overageAmountOf('pro', 250)).toBe(600);
    expect(overageAmountOf('max', 0)).toBe(0);
  });
});

describe('planCatalog', () => {
  it('lists the priced plans with their prices for both intervals', () => {
    const catalog = planCatalog();
    expect(catalog.currency).toBe('DOP');
    expect(catalog.annualDiscountPercent).toBe(10);
    expect(catalog.plans.map((plan) => plan.id)).toEqual(['essential', 'pro', 'max']);
    expect(catalog.plans[1]).toEqual({
      id: 'pro',
      users: 3,
      transactions: 1000,
      price: { monthly: 800, annual: 8640 },
      overageUnitPrice: 2.4,
    });
  });
});

describe('planDiscountSchema', () => {
  it.each([
    { kind: 'percent', value: 20 },
    { kind: 'percent', value: 12.5 },
    { kind: 'percent', value: 100 },
    { kind: 'amount', value: 95 },
    { kind: 'amount', value: 99.99 },
  ])('accepts %o', (discount) => {
    expect(planDiscountSchema.parse(discount)).toEqual(discount);
  });

  it.each([
    { kind: 'percent', value: 0 },
    { kind: 'percent', value: -5 },
    { kind: 'percent', value: 100.5 },
    { kind: 'percent', value: 12.345 },
    { kind: 'amount', value: 0 },
    { kind: 'amount', value: -10 },
    { kind: 'amount', value: 10.001 },
    { kind: 'free', value: 10 },
    { kind: 'percent' },
    { value: 10 },
  ])('refuses %o', (discount) => {
    expect(planDiscountSchema.safeParse(discount).success).toBe(false);
  });
});

describe('planChargeOf', () => {
  it('charges the price when there is no discount', () => {
    expect(planChargeOf('essential', 'monthly')).toEqual({
      price: 475,
      discountAmount: 0,
      total: 475,
    });
  });

  it('takes a percentage off the price', () => {
    expect(planChargeOf('essential', 'monthly', { kind: 'percent', value: 20 })).toEqual({
      price: 475,
      discountAmount: 95,
      total: 380,
    });
  });

  it('takes pesos off the price of one charge', () => {
    expect(planChargeOf('pro', 'monthly', { kind: 'amount', value: 100 })).toEqual({
      price: 800,
      discountAmount: 100,
      total: 700,
    });
  });

  it('discounts the annual price, the annual saving already taken: a year, not a month', () => {
    expect(planChargeOf('pro', 'annual', { kind: 'percent', value: 10 })).toEqual({
      price: 8640,
      discountAmount: 864,
      total: 7776,
    });
    expect(planChargeOf('pro', 'annual', { kind: 'amount', value: 640 })).toEqual({
      price: 8640,
      discountAmount: 640,
      total: 8000,
    });
  });

  it('keeps to the centavo', () => {
    // 475 * 12.5% = 59.375.
    const charge = planChargeOf('essential', 'monthly', { kind: 'percent', value: 12.5 });
    expect(charge.discountAmount).toBe(59.38);
    expect(charge.total).toBe(415.62);
  });

  it('is free at 100%', () => {
    expect(planChargeOf('max', 'monthly', { kind: 'percent', value: 100 }).total).toBe(0);
  });

  it('never takes more than the price, whatever the amount', () => {
    expect(planChargeOf('essential', 'monthly', { kind: 'amount', value: 1000 })).toEqual({
      price: 475,
      discountAmount: 475,
      total: 0,
    });
  });
});
