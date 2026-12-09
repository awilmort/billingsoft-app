import { describe, expect, it } from 'vitest';
import type { LineTax } from '@billingsoft/shared';
import { computeTotals } from './totals';

const line = (quantity: string, unitPrice: string, tax: LineTax) => ({ quantity, unitPrice, tax });
const fixed = (values: { toFixed(dp: number): string }[]) =>
  values.map((value) => value.toFixed(2));

describe('computeTotals', () => {
  it('totals a mixed-rate invoice as DGII does', () => {
    const totals = computeTotals([
      line('1', '1500', 'itbis18'),
      line('3', '333.3333', 'itbis18'),
      line('2.5', '100.10', 'itbis16'),
      line('1', '50', 'itbis0'),
      line('1', '200.0050', 'exempt'),
    ]);

    expect(fixed(totals.lines.map((l) => l.amount))).toEqual([
      '1500.00',
      '1000.00',
      '250.25',
      '50.00',
      '200.01',
    ]);
    expect(
      totals.itbisRates.map((r) => [r.indicator, r.rate, r.base.toFixed(2), r.itbis.toFixed(2)]),
    ).toEqual([
      [1, 18, '2500.00', '450.00'],
      [2, 16, '250.25', '40.04'],
      [3, 0, '50.00', '0.00'],
    ]);
    expect(
      fixed([totals.taxedTotal!, totals.exemptTotal!, totals.itbisTotal!, totals.total]),
    ).toEqual(['2800.25', '200.01', '490.04', '3490.30']);
  });

  it('computes ITBIS on each rate’s total, not line by line', () => {
    // Per line, 0.10 × 18% = 0.018 would round to 0.02 three times (0.06); DGII taxes the sum.
    const totals = computeTotals([0, 1, 2].map(() => line('1', '0.10', 'itbis18')));

    expect(totals.itbisTotal!.toFixed(2)).toBe('0.05');
    expect(totals.total.toFixed(2)).toBe('0.35');
  });

  it('rounds half up at the second decimal, with no binary-float error', () => {
    // 0.125 and 1.005 are the classic cases a float rounds down.
    const totals = computeTotals([line('1', '0.125', 'exempt'), line('1', '1.005', 'exempt')]);

    expect(fixed(totals.lines.map((l) => l.amount))).toEqual(['0.13', '1.01']);
  });

  it('has no ITBIS amounts when every line is exempt', () => {
    const totals = computeTotals([line('2', '10', 'exempt')]);

    expect(totals).toMatchObject({ itbisRates: [], taxedTotal: undefined, itbisTotal: undefined });
    expect(totals.total.toFixed(2)).toBe('20.00');
  });

  it('totals what lines withhold, by tax, without changing the total', () => {
    const totals = computeTotals([
      { ...line('1', '1000', 'itbis18'), withholding: { itbis: '180', isr: '100.10' } },
      { ...line('1', '500', 'exempt'), withholding: { isr: '0.20' } },
      line('1', '100', 'itbis18'),
    ]);

    expect(fixed([totals.itbisWithheld!, totals.isrWithheld!])).toEqual(['180.00', '100.30']);
    expect(totals.total.toFixed(2)).toBe('1798.00');
  });

  it('has no withholding totals when no line states that tax', () => {
    const totals = computeTotals([{ ...line('1', '10', 'exempt'), withholding: { isr: '1' } }]);

    expect(totals.itbisWithheld).toBeUndefined();
    expect(totals.isrWithheld!.toFixed(2)).toBe('1.00');
  });
});

const tip = (quantity: string, unitPrice: string, tax: LineTax) => ({
  ...line(quantity, unitPrice, tax),
  legalTip: true,
});
const money = (value: { toFixed(dp: number): string } | undefined) => value?.toFixed(2);

describe('computeTotals: the legal tip', () => {
  it('is 10% of the lines that carry it, outside the ITBIS base, and part of the total', () => {
    const totals = computeTotals([tip('1', '1000', 'itbis18'), line('1', '500', 'itbis18')]);

    expect(money(totals.legalTip)).toBe('100.00');
    expect(money(totals.itbisTotal)).toBe('270.00');
    expect(money(totals.total)).toBe('1870.00');
  });

  it('has none when no line carries it', () => {
    expect(computeTotals([line('1', '1000', 'itbis18')]).legalTip).toBeUndefined();
  });

  it('is computed on an exempt line too, which it does not tax', () => {
    const totals = computeTotals([tip('1', '200', 'exempt')]);

    expect(money(totals.legalTip)).toBe('20.00');
    expect(money(totals.total)).toBe('220.00');
  });

  it('is rounded half up to the centavo', () => {
    // 10% of 0.25 is 0.025.
    expect(money(computeTotals([tip('1', '0.25', 'exempt')]).legalTip)).toBe('0.03');
  });
});

describe('computeTotals: prices that include ITBIS', () => {
  const inclusive = { pricesIncludeTax: true };

  it('takes the base out of each rate’s prices and taxes that', () => {
    const totals = computeTotals(
      [line('1', '118', 'itbis18'), line('1', '116', 'itbis16'), line('1', '50', 'itbis0')],
      inclusive,
    );

    expect(totals.itbisRates.map((r) => [r.indicator, money(r.base), money(r.itbis)])).toEqual([
      [1, '100.00', '18.00'],
      [2, '100.00', '16.00'],
      [3, '50.00', '0.00'],
    ]);
    expect(money(totals.total)).toBe('284.00');
  });

  it('leaves exempt prices as they are', () => {
    expect(money(computeTotals([line('1', '200', 'exempt')], inclusive).total)).toBe('200.00');
  });

  it('derives the base and the ITBIS with DGII’s rounding, which can differ from the price by a centavo', () => {
    // 100 / 1.18 = 84.7457…, rounded to 84.75; × 18% = 15.255, rounded to 15.26.
    const totals = computeTotals([line('1', '100', 'itbis18')], inclusive);

    expect(money(totals.itbisRates[0]!.base)).toBe('84.75');
    expect(money(totals.total)).toBe('100.01');
  });

  it('computes the tip on the price without ITBIS', () => {
    const totals = computeTotals([tip('1', '118', 'itbis18')], inclusive);

    expect(money(totals.legalTip)).toBe('10.00');
    expect(money(totals.total)).toBe('128.00');
  });
});

describe('computeTotals: discounts and surcharges', () => {
  const adjustment = (
    kind: 'discount' | 'surcharge',
    tax: LineTax,
    mode: 'percent' | 'amount',
    value: string,
  ) => ({ kind, description: 'Cargo', tax, mode, value });

  it('lowers the base of the category it names, and with it the ITBIS', () => {
    const totals = computeTotals([line('1', '1000', 'itbis18'), line('1', '200', 'exempt')], {
      adjustments: [adjustment('discount', 'itbis18', 'percent', '10')],
    });

    expect(totals.adjustments.map((a) => [a.indicator, money(a.amount)])).toEqual([[1, '100.00']]);
    expect(money(totals.itbisRates[0]!.base)).toBe('900.00');
    expect(money(totals.itbisTotal)).toBe('162.00');
    expect(money(totals.exemptTotal)).toBe('200.00');
    expect(money(totals.total)).toBe('1262.00');
  });

  it('raises the base with a surcharge, which can be a fixed amount', () => {
    const totals = computeTotals([line('1', '1000', 'itbis18')], {
      adjustments: [adjustment('surcharge', 'itbis18', 'amount', '50')],
    });

    expect(money(totals.itbisRates[0]!.base)).toBe('1050.00');
    expect(money(totals.total)).toBe('1239.00');
  });

  it('adds several to the base without compounding them', () => {
    const totals = computeTotals([line('1', '1000', 'exempt')], {
      adjustments: [
        adjustment('discount', 'exempt', 'percent', '10'),
        adjustment('discount', 'exempt', 'percent', '10'),
      ],
    });

    expect(money(totals.exemptTotal)).toBe('800.00');
  });

  it('states a fixed amount in the document’s price terms: net of ITBIS when prices include it', () => {
    const totals = computeTotals([line('1', '1180', 'itbis18')], {
      pricesIncludeTax: true,
      adjustments: [adjustment('discount', 'itbis18', 'amount', '118')],
    });

    expect(money(totals.adjustments[0]!.amount)).toBe('100.00');
    expect(money(totals.itbisRates[0]!.base)).toBe('900.00');
    expect(money(totals.total)).toBe('1062.00');
  });

  it('lowers the base the tip is computed on, as DGII does (its rejection 11094 case)', () => {
    // DGII's forum case: 5,850 less a 10% discount (585). The tip is 10% of 5,265, not of 5,850.
    const totals = computeTotals([tip('1', '5850', 'itbis18')], {
      adjustments: [adjustment('discount', 'itbis18', 'percent', '10')],
    });

    expect(money(totals.itbisRates[0]!.base)).toBe('5265.00');
    expect(money(totals.itbisTotal)).toBe('947.70');
    expect(money(totals.legalTip)).toBe('526.50');
    expect(money(totals.total)).toBe('6739.20');
  });

  it('puts only the share of the discount that belongs to the tipped lines against the tip', () => {
    // 1,000 tipped and 1,000 not, 10% off the lot (200): 100 of it falls on the tipped line.
    const totals = computeTotals([tip('1', '1000', 'itbis18'), line('1', '1000', 'itbis18')], {
      adjustments: [adjustment('discount', 'itbis18', 'percent', '10')],
    });

    expect(money(totals.legalTip)).toBe('90.00');
  });

  it('adds a surcharge to the tip’s base too', () => {
    const totals = computeTotals([tip('1', '1000', 'itbis18')], {
      adjustments: [adjustment('surcharge', 'itbis18', 'amount', '100')],
    });

    expect(money(totals.legalTip)).toBe('110.00');
  });
});

describe('computeTotals: a line’s own discount and surcharge', () => {
  const discounted = (
    quantity: string,
    unitPrice: string,
    tax: LineTax,
    adjustments: {
      discount?: { mode: 'percent' | 'amount'; value: string };
      surcharge?: { mode: 'percent' | 'amount'; value: string };
    },
  ) => ({ ...line(quantity, unitPrice, tax), ...adjustments });
  const lineOf = (totals: ReturnType<typeof computeTotals>, index = 0) => ({
    gross: money(totals.lines[index]!.gross),
    discount: money(totals.lines[index]!.discount),
    surcharge: money(totals.lines[index]!.surcharge),
    amount: money(totals.lines[index]!.amount),
  });

  it('makes a line’s amount its quantity × price, less the discount, plus the surcharge', () => {
    const totals = computeTotals([
      discounted('2', '150', 'itbis18', {
        discount: { mode: 'percent', value: '10' },
        surcharge: { mode: 'amount', value: '5' },
      }),
    ]);

    expect(lineOf(totals)).toEqual({
      gross: '300.00',
      discount: '30.00',
      surcharge: '5.00',
      amount: '275.00',
    });
    expect(money(totals.itbisRates[0]!.base)).toBe('275.00');
    expect(money(totals.total)).toBe('324.50');
  });

  it('states nothing for a line that has neither', () => {
    const totals = computeTotals([line('1', '10', 'itbis18')]);

    expect(lineOf(totals)).toEqual({
      gross: '10.00',
      discount: undefined,
      surcharge: undefined,
      amount: '10.00',
    });
  });

  it('takes both percentages of the line’s amount, never one of the other', () => {
    const totals = computeTotals([
      discounted('1', '1000', 'exempt', {
        discount: { mode: 'percent', value: '10' },
        surcharge: { mode: 'percent', value: '10' },
      }),
    ]);

    expect(lineOf(totals)).toMatchObject({
      discount: '100.00',
      surcharge: '100.00',
      amount: '1000.00',
    });
  });

  it('takes a percentage of the line’s amount rounded to the centavo, and rounds it half up', () => {
    // 3 × 333.3333 = 999.9999 → 1000.00; 10.5% of it is 105.00. 10% of 1.05 is 0.105 → 0.11.
    const totals = computeTotals([
      discounted('3', '333.3333', 'exempt', { discount: { mode: 'percent', value: '10.5' } }),
      discounted('1', '1.05', 'exempt', { discount: { mode: 'percent', value: '10' } }),
    ]);

    expect(lineOf(totals, 0).discount).toBe('105.00');
    expect(lineOf(totals, 1)).toMatchObject({ discount: '0.11', amount: '0.94' });
  });

  it('lowers the base of the line’s own category and nothing else: a fixed amount on a mixed ticket', () => {
    // What a global adjustment cannot say: DGII wants a percentage when categories are mixed.
    const totals = computeTotals([
      line('1', '1000', 'itbis18'),
      discounted('1', '200', 'exempt', { discount: { mode: 'amount', value: '50' } }),
    ]);

    expect(money(totals.itbisRates[0]!.base)).toBe('1000.00');
    expect(money(totals.exemptTotal)).toBe('150.00');
    expect(money(totals.total)).toBe('1330.00');
  });

  it('states an amount in the price terms of the document: with ITBIS when its prices have it', () => {
    const totals = computeTotals(
      [discounted('1', '1180', 'itbis18', { discount: { mode: 'amount', value: '118' } })],
      { pricesIncludeTax: true },
    );

    expect(lineOf(totals)).toMatchObject({ discount: '118.00', amount: '1062.00' });
    expect(money(totals.itbisRates[0]!.base)).toBe('900.00');
    expect(money(totals.itbisTotal)).toBe('162.00');
    expect(money(totals.total)).toBe('1062.00');
  });

  it('comes before the global adjustments, which work on what the lines come to', () => {
    // 1,000 less its own 10% is 900; a global 10% is then of 900 (90), not of 1,000.
    const totals = computeTotals(
      [discounted('1', '1000', 'itbis18', { discount: { mode: 'percent', value: '10' } })],
      {
        adjustments: [
          {
            kind: 'discount',
            description: 'Cortesía',
            tax: 'itbis18',
            mode: 'percent',
            value: '10',
          },
        ],
      },
    );

    expect(money(totals.adjustments[0]!.amount)).toBe('90.00');
    expect(money(totals.itbisRates[0]!.base)).toBe('810.00');
  });

  it('lowers the base of the tip, but only on the tipped line it belongs to', () => {
    const totals = computeTotals([
      {
        ...discounted('1', '1000', 'itbis18', { discount: { mode: 'amount', value: '100' } }),
        legalTip: true,
      },
      // The untipped line’s discount is none of the tip’s business, which a global one would spread.
      discounted('1', '1000', 'itbis18', { discount: { mode: 'amount', value: '500' } }),
    ]);

    expect(money(totals.legalTip)).toBe('90.00');
  });

  it('takes the tip’s base out of the ITBIS of a discounted line when prices include it', () => {
    const totals = computeTotals(
      [
        {
          ...discounted('1', '1180', 'itbis18', { discount: { mode: 'amount', value: '118' } }),
          legalTip: true,
        },
      ],
      { pricesIncludeTax: true },
    );

    // (1,180 − 118) / 1.18 = 900.
    expect(money(totals.legalTip)).toBe('90.00');
    expect(money(totals.total)).toBe('1152.00');
  });

  it('adds a surcharge to the tip’s base', () => {
    const totals = computeTotals([
      {
        ...discounted('1', '1000', 'exempt', { surcharge: { mode: 'percent', value: '5' } }),
        legalTip: true,
      },
    ]);

    expect(money(totals.legalTip)).toBe('105.00');
  });

  it('can take a line to nothing', () => {
    const totals = computeTotals([
      discounted('1', '100', 'itbis18', { discount: { mode: 'percent', value: '100' } }),
    ]);

    expect(lineOf(totals).amount).toBe('0.00');
    expect(money(totals.total)).toBe('0.00');
  });
});
