import { describe, expect, it } from 'vitest';
import {
  CUSTOM_PLAN_MIN_TRANSACTIONS,
  customMonthlyPriceOf,
  customStepPriceOf,
  customTransactionsSchema,
  OFFERED_PLAN_IDS,
  overageAmountOf,
  overageUnitPriceFor,
  overageUnitPriceOf,
  planIncludesApi,
  upgradeRecommendationOf,
  VOLUME_OVERAGE_MULTIPLIER,
  DEFAULT_MONTHLY_PRICES,
  PARTNER_CUSTOMER_DISCOUNT,
  planCatalog,
  planChargeOf,
  planDiscountSchema,
  PLAN_IDS,
  PLAN_TERMS,
  priceOf,
  termsOf,
} from './plans';

describe('plan terms', () => {
  it('are the published plans', () => {
    expect(PLAN_TERMS).toEqual({
      essential: { users: 1, transactions: 300, monthlyPrice: 475, overageMultiplier: 3 },
      pro: { users: 3, transactions: 1000, monthlyPrice: 800, overageMultiplier: 3 },
      max: { users: 5, transactions: 3000, monthlyPrice: 1500, overageMultiplier: 3 },
      business: { users: 10, transactions: 10_000, monthlyPrice: 4500, overageMultiplier: 1.25 },
      scale: { users: 20, transactions: 25_000, monthlyPrice: 10_000, overageMultiplier: 1.25 },
      partner: { users: 5, transactions: 3000, monthlyPrice: 1500, overageMultiplier: 3 },
    });
  });

  it('leave a custom plan without terms: its limits are negotiated, not enforced', () => {
    expect(termsOf('custom')).toBeUndefined();
    expect(termsOf('pro')).toEqual(PLAN_TERMS.pro);
  });

  it('give the partner plan a platform fee of RD$1,500 a month, with a Max-sized allowance', () => {
    expect(termsOf('partner')).toEqual(PLAN_TERMS.partner);
  });

  it('keep the partner plan out of what a customer or a partner can pick', () => {
    expect(OFFERED_PLAN_IDS).toEqual(['essential', 'pro', 'max', 'business', 'scale']);
    expect(PLAN_IDS).toEqual([...OFFERED_PLAN_IDS, 'partner', 'custom']);
  });

  it('give the API to every plan from Pro up, and not to Esencial', () => {
    expect(OFFERED_PLAN_IDS.filter(planIncludesApi)).toEqual(['pro', 'max', 'business', 'scale']);
  });

  it('get cheaper per transaction as they grow', () => {
    const perTransaction = OFFERED_PLAN_IDS.map(
      (id) => PLAN_TERMS[id].monthlyPrice / PLAN_TERMS[id].transactions,
    );
    expect(perTransaction.map((price) => Number(price.toFixed(2)))).toEqual([
      1.58, 0.8, 0.5, 0.45, 0.4,
    ]);
  });
});

describe('priceOf', () => {
  it.each([
    ['essential', 475, 5130],
    ['pro', 800, 8640],
    ['max', 1500, 16200],
    ['business', 4500, 48600],
    ['scale', 10000, 108000],
    ['partner', 1500, 16200],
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
    ['partner', 1.5],
  ] as const)('prices an extra %s transaction at three times its own: %f', (plan, unit) => {
    expect(overageUnitPriceOf(plan)).toBe(unit);
  });

  it.each([
    ['business', 0.56],
    ['scale', 0.5],
  ] as const)('prices an extra %s transaction at a quarter more than its own: %f', (plan, unit) => {
    expect(overageUnitPriceOf(plan)).toBe(unit);
  });

  it('follows the price a contract was signed at, not the list’s', () => {
    expect(overageUnitPriceOf('pro', 1600)).toBe(4.8);
    expect(
      overageUnitPriceFor({ transactions: 30_000, monthlyPrice: 12_000, overageMultiplier: 1.25 }),
    ).toBe(0.5);
  });

  it('charges the unit price for each extra transaction', () => {
    expect(overageAmountOf('essential', 10)).toBe(47.5);
    expect(overageAmountOf('pro', 250)).toBe(600);
    expect(overageAmountOf('max', 0)).toBe(0);
  });
});

describe('planCatalog', () => {
  it('lists the offered plans with their prices for both intervals', () => {
    const catalog = planCatalog();
    expect(catalog.currency).toBe('DOP');
    expect(catalog.annualDiscountPercent).toBe(10);
    expect(catalog.plans.map((plan) => plan.id)).toEqual([
      'essential',
      'pro',
      'max',
      'business',
      'scale',
    ]);
    expect(catalog.plans[1]).toMatchObject({
      id: 'pro',
      users: 3,
      transactions: 1000,
      price: { monthly: 800, annual: 8640 },
      overageUnitPrice: 2.4,
    });
  });

  it('states the Partner plan’s platform fee, with what it includes', () => {
    expect(planCatalog().partnerPlan).toEqual({
      users: 5,
      transactions: 3000,
      price: { monthly: 1500, annual: 16200 },
    });
  });

  it('follows the prices it is given: the list an operator edited', () => {
    const catalog = planCatalog({
      essential: 500,
      pro: 1000,
      max: 2000,
      business: 5000,
      scale: 12_500,
      partner: 2500,
    });

    expect(catalog.plans.map((plan) => plan.price.monthly)).toEqual([
      500, 1000, 2000, 5000, 12_500,
    ]);
    expect(catalog.plans.map((plan) => plan.partnerPrice.monthly)).toEqual([
      350, 700, 1400, 3500, 8750,
    ]);
    expect(catalog.plans.map((plan) => plan.overageUnitPrice)).toEqual([5, 3, 2, 0.63, 0.63]);
    expect(catalog.customPlan.stepPrice).toBe(2500);
    expect(catalog.partnerPlan.price).toEqual({ monthly: 2500, annual: 27000 });
  });

  it('tells a partner what each plan costs it for a customer: 30% below retail', () => {
    const catalog = planCatalog();

    expect(catalog.partnerDiscountPercent).toBe(30);
    expect(catalog.plans.map(({ id, partnerPrice }) => [id, partnerPrice])).toEqual([
      ['essential', { monthly: 332.5, annual: 3591 }],
      ['pro', { monthly: 560, annual: 6048 }],
      ['max', { monthly: 1050, annual: 11340 }],
      ['business', { monthly: 3150, annual: 34020 }],
      ['scale', { monthly: 7000, annual: 75600 }],
    ]);
  });

  it('states how a custom plan is sized and what it costs', () => {
    expect(planCatalog().customPlan).toEqual({
      minTransactions: 30_000,
      maxTransactions: 1_000_000,
      stepTransactions: 5000,
      stepPrice: 2000,
      overageUnitPrice: 0.5,
    });
  });
});

describe('custom plan', () => {
  it('starts one step above the largest plan, at the price per transaction of that plan', () => {
    expect(CUSTOM_PLAN_MIN_TRANSACTIONS).toBe(30_000);
    expect(customStepPriceOf()).toBe(2000);
    expect(customMonthlyPriceOf(30_000)).toBe(12_000);
    expect(customMonthlyPriceOf(35_000)).toBe(14_000);
    expect(customMonthlyPriceOf(100_000)).toBe(40_000);
  });

  it('follows the largest plan’s price on the list an operator edited', () => {
    const prices = { ...DEFAULT_MONTHLY_PRICES, scale: 12_500 };
    expect(customStepPriceOf(prices)).toBe(2500);
    expect(customMonthlyPriceOf(30_000, prices)).toBe(15_000);
  });

  it('charges extras at a quarter more than a transaction of the contract costs', () => {
    expect(VOLUME_OVERAGE_MULTIPLIER).toBe(1.25);
  });

  it.each([30_000, 35_000, 250_000, 1_000_000])('accepts %i transactions a month', (value) => {
    expect(customTransactionsSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    [25_000, 'empieza en 30000'],
    [30_100, 'múltiplos de 5000'],
    [32_500, 'múltiplos de 5000'],
    [1_005_000, 'escríbanos'],
    [30_000.5, 'número entero'],
  ])('refuses %s transactions a month', (value, message) => {
    const result = customTransactionsSchema.safeParse(value);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(message);
  });
});

describe('upgradeRecommendationOf', () => {
  const allowance = (plan: 'pro' | 'max' | 'business' | 'scale') => PLAN_TERMS[plan];
  const recommend = (
    plan: 'pro' | 'max' | 'business' | 'scale',
    used: number,
    discount?: Parameters<typeof upgradeRecommendationOf>[0]['discount'],
  ) =>
    upgradeRecommendationOf({
      allowance: allowance(plan),
      used,
      prices: DEFAULT_MONTHLY_PRICES,
      discount,
    });

  it('says nothing while the plan covers the month', () => {
    expect(recommend('max', 3000)).toBeNull();
  });

  it('says nothing when staying costs less than the next plan', () => {
    // Max, 4,000 used: 1,500 + 1,000 × 1.50 = 3,000, against Business at 4,500.
    expect(recommend('max', 4000)).toBeNull();
  });

  it('recommends the next plan once the extras cost more than moving up', () => {
    // Max, 6,000 used: 1,500 + 3,000 × 1.50 = 6,000, against Business at 4,500.
    expect(recommend('max', 6000)).toEqual({
      plan: 'business',
      transactions: 10_000,
      monthlyPrice: 4500,
      currentMonthTotal: 6000,
    });
  });

  it('recommends the smallest plan that covers the month, not the next one up', () => {
    // Pro, 2,500 used: 800 + 1,500 × 2.40 = 4,400, and Max (3,000) at 1,500 covers it.
    expect(recommend('pro', 2500)).toMatchObject({ plan: 'max', monthlyPrice: 1500 });
  });

  it('recommends a custom plan beyond the largest, sized to the month rounded up to a step', () => {
    // Scale, 31,000 used: 10,000 + 6,000 × 0.50 = 13,000, against 35,000 custom at 14,000: stay.
    expect(recommend('scale', 31_000)).toBeNull();
    // Scale, 40,000 used: 10,000 + 15,000 × 0.50 = 17,500, against 40,000 custom at 16,000.
    expect(recommend('scale', 40_000)).toEqual({
      plan: 'custom',
      transactions: 40_000,
      monthlyPrice: 16_000,
      currentMonthTotal: 17_500,
    });
  });

  it('compares what the Organization pays: its discount comes off every plan, never the extras', () => {
    const wholesale = { kind: 'percent', value: 30 } as const;
    // Max at 1,050 + 3,000 × 1.50 = 5,550, against Business at 3,150.
    expect(recommend('max', 6000, wholesale)).toEqual({
      plan: 'business',
      transactions: 10_000,
      monthlyPrice: 3150,
      currentMonthTotal: 5550,
    });
  });

  it('recommends the custom plan from a contract of its own size', () => {
    const result = upgradeRecommendationOf({
      allowance: { transactions: 30_000, monthlyPrice: 12_000, overageMultiplier: 1.25 },
      used: 45_000,
      prices: DEFAULT_MONTHLY_PRICES,
    });
    // 12,000 + 15,000 × 0.50 = 19,500, against 45,000 custom at 18,000.
    expect(result).toEqual({
      plan: 'custom',
      transactions: 45_000,
      monthlyPrice: 18_000,
      currentMonthTotal: 19_500,
    });
  });
});

describe('what a partner’s customers cost the partner', () => {
  it('is 30% off the plan’s price, whichever the interval', () => {
    expect(PARTNER_CUSTOMER_DISCOUNT).toEqual({ kind: 'percent', value: 30 });
    expect(planChargeOf('pro', 'monthly', PARTNER_CUSTOMER_DISCOUNT)).toEqual({
      price: 800,
      discountAmount: 240,
      total: 560,
    });
    expect(planChargeOf('pro', 'annual', PARTNER_CUSTOMER_DISCOUNT)).toEqual({
      price: 8640,
      discountAmount: 2592,
      total: 6048,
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
