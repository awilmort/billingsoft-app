import { DEFAULT_MONTHLY_PRICES } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { isFreePlan } from './billing';

const pro = {
  plan: 'pro',
  billingInterval: 'monthly',
  partnerId: undefined,
  contract: undefined,
} as const;

describe('a plan that costs nothing', () => {
  it('is one whose discount covers the whole price: a 100% discount, or an amount as large as it', () => {
    expect(
      isFreePlan({ ...pro, discount: { kind: 'percent', value: 100 } }, DEFAULT_MONTHLY_PRICES),
    ).toBe(true);
    expect(
      isFreePlan({ ...pro, discount: { kind: 'amount', value: 800 } }, DEFAULT_MONTHLY_PRICES),
    ).toBe(true);
    expect(
      isFreePlan({ ...pro, discount: { kind: 'amount', value: 5000 } }, DEFAULT_MONTHLY_PRICES),
    ).toBe(true);
  });

  it('is not one with no discount, or one that leaves something to pay', () => {
    expect(isFreePlan(pro, DEFAULT_MONTHLY_PRICES)).toBe(false);
    expect(
      isFreePlan({ ...pro, discount: { kind: 'percent', value: 99 } }, DEFAULT_MONTHLY_PRICES),
    ).toBe(false);
    expect(
      isFreePlan({ ...pro, discount: { kind: 'amount', value: 799.99 } }, DEFAULT_MONTHLY_PRICES),
    ).toBe(false);
  });

  it('stops being free when the price list rises above an amount discount', () => {
    const discount = { kind: 'amount', value: 800 } as const;

    expect(isFreePlan({ ...pro, discount }, { ...DEFAULT_MONTHLY_PRICES, pro: 900 })).toBe(false);
  });

  it('is not a plan with no price to work out', () => {
    expect(
      isFreePlan(
        { ...pro, plan: 'custom', discount: { kind: 'percent', value: 100 } },
        DEFAULT_MONTHLY_PRICES,
      ),
    ).toBe(false);
  });
});
