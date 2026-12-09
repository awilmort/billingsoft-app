import type { MonthlyPrices } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { customerLines, prorationLines, prorationOf } from './chargeLines';

const PRICES: MonthlyPrices = {
  essential: 475,
  pro: 800,
  max: 1500,
  business: 4500,
  scale: 10_000,
  partner: 1500,
};

const customer = (plan: string, contract?: { transactions: number; monthlyPrice: number }) =>
  ({
    plan,
    partnerId: 'partner',
    billingInterval: 'annual',
    discount: undefined,
    ...(contract && { contract: { ...contract, startedAt: new Date() } }),
  }) as never;

/** A partner whose cycle starts on the 22nd: 22 October to 22 November (31 days). */
const ANCHOR = new Date('2026-10-22T12:00:00Z');

describe('what a customer owes for the days left in the partner’s cycle', () => {
  it('is the partner’s price for the plan, in the share of the cycle that remains, today counted', () => {
    // 26 days of 31 left on 27 October: RD$560 (800 less 30%) × 26 / 31.
    const proration = prorationOf(
      customer('pro'),
      ANCHOR,
      new Date('2026-10-27T15:00:00Z'),
      PRICES,
    );

    expect(proration).toEqual({ plan: 'pro', days: 26, cycleDays: 31, amount: 469.68 });
  });

  it('is the whole month on the day the cycle starts, and a single day on the last', () => {
    const first = prorationOf(customer('pro'), ANCHOR, ANCHOR, PRICES);
    const last = prorationOf(customer('pro'), ANCHOR, new Date('2026-11-21T15:00:00Z'), PRICES);

    expect(first).toMatchObject({ days: 31, amount: 560 });
    expect(last).toMatchObject({ days: 1, amount: 18.07 });
  });

  it('counts the days of the cycle it is in: a shorter month has fewer', () => {
    const february = prorationOf(
      customer('pro'),
      new Date('2026-01-31T12:00:00Z'),
      new Date('2026-02-10T15:00:00Z'),
      PRICES,
    );

    // 31 January to the 28th of February (the cycle is the end of the month): 28 days.
    expect(february).toMatchObject({ cycleDays: 28, days: 18 });
  });

  it('says what a custom plan with a contract is, by its size', () => {
    const proration = prorationOf(
      customer('custom', { transactions: 30_000, monthlyPrice: 12_000 }),
      ANCHOR,
      ANCHOR,
      PRICES,
    );

    expect(proration).toMatchObject({ plan: 'custom', transactions: 30_000, amount: 8400 });
  });

  it('is nothing for a custom plan with no contract: it has no price', () => {
    expect(prorationOf(customer('custom'), ANCHOR, ANCHOR, PRICES)).toBeNull();
  });
});

describe('the lines of a partner’s customers', () => {
  const lines = (customers: { customer: never; used: number }[], index = 1) =>
    customerLines({
      customers,
      anchor: ANCHOR,
      index,
      extrasPeriod: index === 0 ? null : '2026-11',
      prices: PRICES,
    });

  it('are one for each plan with the customers on it, whoever they are', () => {
    const result = lines([
      { customer: customer('pro'), used: 0 },
      { customer: customer('essential'), used: 0 },
      { customer: customer('pro'), used: 0 },
    ]);

    expect(result.map((line) => [line.quantity, line.amount])).toEqual([
      [2, 1120],
      [1, 332.5],
    ]);
    expect(result[0]).toMatchObject({
      description: 'Clientes — plan Pro (22/11/2026 al 21/12/2026), descuento 30%',
      discount: { kind: 'percent', value: 30, amount: 480 },
    });
  });

  it('keep custom plans of another size apart, though they are the same plan', () => {
    const result = lines([
      { customer: customer('custom', { transactions: 30_000, monthlyPrice: 12_000 }), used: 0 },
      { customer: customer('custom', { transactions: 35_000, monthlyPrice: 14_000 }), used: 0 },
      { customer: customer('custom', { transactions: 30_000, monthlyPrice: 12_000 }), used: 0 },
    ]);

    expect(result.map((line) => [line.quantity, line.amount])).toEqual([
      [2, 16_800],
      [1, 9800],
    ]);
    expect(result[1]!.description).toContain('Personalizado de 35,000 transacciones');
  });

  it('add the extra transactions of the month before up by their price, whoever issued them', () => {
    const result = lines([
      { customer: customer('essential'), used: 302 },
      { customer: customer('essential'), used: 303 },
      { customer: customer('pro'), used: 1001 },
      { customer: customer('pro'), used: 10 },
    ]);

    const extras = result.filter((line) => line.kind === 'overage');
    // Esencial and Pro cost RD$4.75 and RD$2.40 each beyond the plan; the two Esencial add up.
    expect(extras.map((line) => [line.quantity, line.amount])).toEqual([
      [5, 23.75],
      [1, 2.4],
    ]);
    expect(extras[0]!.description).toContain('× RD$4.75 (01/11/2026 al 30/11/2026)');
  });
});

describe('the lines of the days customers were added in', () => {
  it('are one for each plan and number of days, with how many customers that is', () => {
    const lines = prorationLines([
      { plan: 'pro', days: 7, cycleDays: 31, amount: 126.45 },
      { plan: 'pro', days: 7, cycleDays: 31, amount: 126.45 },
      { plan: 'pro', days: 3, cycleDays: 31, amount: 54.19 },
    ]);

    expect(lines.map((line) => [line.description, line.quantity, line.amount])).toEqual([
      ['Clientes agregados — plan Pro, prorrateo de 7 de 31 días', 2, 252.9],
      ['Clientes agregados — plan Pro, prorrateo de 3 de 31 días', 1, 54.19],
    ]);
  });

  it('says a whole cycle is one, not a proration of all its days', () => {
    const [line] = prorationLines([{ plan: 'essential', days: 31, cycleDays: 31, amount: 332.5 }]);

    expect(line!.description).toBe('Clientes agregados — plan Esencial, ciclo completo de 31 días');
  });
});
