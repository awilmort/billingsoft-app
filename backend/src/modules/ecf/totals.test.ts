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

    expect(fixed(totals.lineAmounts)).toEqual(['1500.00', '1000.00', '250.25', '50.00', '200.01']);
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

    expect(fixed(totals.lineAmounts)).toEqual(['0.13', '1.01']);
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
