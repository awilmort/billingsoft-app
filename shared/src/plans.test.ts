import { describe, expect, it } from 'vitest';
import {
  overageAmountOf,
  overageUnitPriceOf,
  planCatalog,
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
