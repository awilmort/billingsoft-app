import { describe, expect, it } from 'vitest';
import { planIsFree } from './subscription';

const charge = (total: number) => ({ price: 800, discountAmount: 800 - total, total });

describe('planIsFree', () => {
  it('is a plan BillingSoft charges by card whose price the discount covers', () => {
    expect(planIsFree({ prepaid: true, charge: charge(0) })).toBe(true);
  });

  it('is not a plan with something to pay, or with no price to work out', () => {
    expect(planIsFree({ prepaid: true, charge: charge(0.01) })).toBe(false);
    expect(planIsFree({ prepaid: true, charge: null })).toBe(false);
  });

  it('is not about plans paid another way: those have their own rules', () => {
    expect(planIsFree({ prepaid: false, charge: charge(0) })).toBe(false);
  });
});
