import { describe, expect, it } from 'vitest';
import { computeTotals } from '../ecf/totals';
import {
  annualTermStartsIn,
  chargeTotals,
  netForGross,
  periodLabelEs,
  pesos,
  round2,
  taxRateOf,
  termDays,
  termShare,
} from './chargeMath';

/** The total the e-CF engine gives lines of these amounts: the one an e-CF for them would have. */
const eCfTotal = (amounts: number[], tax: 'itbis18' | 'itbis16' | 'itbis0' | 'exempt') =>
  computeTotals(
    amounts.map((amount) => ({ quantity: '1', unitPrice: amount.toFixed(2), tax })),
  ).total.toNumber();

describe('termShare', () => {
  it('is the whole month for a term that began in an earlier one and has not ended', () => {
    expect(termShare('2026-11', new Date('2026-10-20T14:00:00Z'))).toBe(1);
  });

  it('is nothing of a month before the term began', () => {
    expect(termShare('2026-10', new Date('2026-11-05T14:00:00Z'))).toBe(0);
  });

  it('counts from the day the term began, that day included, in Dominican time', () => {
    // November has 30 days: from the 16th is 15 of them.
    expect(termShare('2026-11', new Date('2026-11-16T14:00:00Z'))).toBe(0.5);
    // The 1st at 02:00 UTC is still 31 October in Santo Domingo: not this month's first day.
    expect(termShare('2026-11', new Date('2026-11-01T02:00:00Z'))).toBe(1);
    expect(termShare('2026-11', new Date('2026-11-01T05:00:00Z'))).toBe(1);
  });

  it('charges one day for a term that began on the last day', () => {
    expect(termShare('2026-11', new Date('2026-11-30T14:00:00Z'))).toBe(0.0333);
  });

  it('uses the length of the month: February in a leap year has 29 days', () => {
    expect(termShare('2028-02', new Date('2028-02-15T14:00:00Z'))).toBe(0.5172);
  });

  it('stops the day before the term ended, which is the first day of the next one', () => {
    const started = new Date('2026-10-01T14:00:00Z');
    const changed = new Date('2026-11-16T14:00:00Z');
    // The old plan has days 1 to 15 of November, the new one 16 to 30: together, the month.
    expect(termDays('2026-11', started, changed)).toEqual({ from: 1, to: 15, of: 30, count: 15 });
    expect(termDays('2026-11', changed)).toEqual({ from: 16, to: 30, of: 30, count: 15 });
    expect(termShare('2026-11', started, changed) + termShare('2026-11', changed)).toBe(1);
  });

  it('covers nothing of a month after the term ended, or before it began', () => {
    const started = new Date('2026-09-10T14:00:00Z');
    const ended = new Date('2026-10-05T14:00:00Z');
    expect(termShare('2026-11', started, ended)).toBe(0);
    expect(termShare('2026-08', started, ended)).toBe(0);
    expect(termDays('2026-10', started, ended).count).toBe(4);
  });

  it('covers nothing of a term that began and ended on the same day', () => {
    const day = new Date('2026-11-10T14:00:00Z');
    expect(termShare('2026-11', day, new Date('2026-11-10T18:00:00Z'))).toBe(0);
  });
});

describe('annualTermStartsIn', () => {
  const started = new Date('2026-03-10T14:00:00Z');

  it('charges the month the term began, and every twelfth after', () => {
    expect(annualTermStartsIn('2026-03', started)).toBe(true);
    expect(annualTermStartsIn('2027-03', started)).toBe(true);
    expect(annualTermStartsIn('2028-03', started)).toBe(true);
  });

  it('does not charge the months in between, nor those before the term began', () => {
    expect(annualTermStartsIn('2026-04', started)).toBe(false);
    expect(annualTermStartsIn('2027-02', started)).toBe(false);
    expect(annualTermStartsIn('2025-03', started)).toBe(false);
  });
});

describe('chargeTotals', () => {
  it('adds ITBIS at 18% to each line, rounded to the centavo, and totals them', () => {
    // 475 → 85.50; 9.50 → 1.71.
    expect(chargeTotals([475, 9.5], 'itbis18')).toEqual({
      subtotal: 484.5,
      itbis: 87.21,
      total: 571.71,
    });
  });

  it('rounds the ITBIS of the sum of the lines, as the e-CF engine does', () => {
    // 0.03 × 3 = 0.09 × 18% = 0.0162 → 0.02. Rounded line by line it would be 0.03.
    expect(chargeTotals([0.03, 0.03, 0.03], 'itbis18').itbis).toBe(0.02);
  });

  it('adds nothing for exempt and zero-rate charges', () => {
    expect(chargeTotals([800], 'exempt')).toEqual({ subtotal: 800, itbis: 0, total: 800 });
    expect(chargeTotals([800], 'itbis0').itbis).toBe(0);
  });

  it('knows the rates', () => {
    expect([
      taxRateOf('itbis18'),
      taxRateOf('itbis16'),
      taxRateOf('itbis0'),
      taxRateOf('exempt'),
    ]).toEqual([18, 16, 0, 0]);
  });

  it('never drifts: 0.1 + 0.2 is 0.3', () => {
    expect(chargeTotals([0.1, 0.2], 'exempt').total).toBe(0.3);
  });
});

describe('labels', () => {
  it('names the month in Spanish', () => {
    expect(periodLabelEs('2026-11')).toBe('noviembre 2026');
    expect(periodLabelEs('2027-01')).toBe('enero 2027');
  });

  it('writes pesos with their centavos', () => {
    expect(pesos(1234.5)).toContain('1,234.50');
  });

  it('rounds to the centavo', () => {
    expect(round2(2.675)).toBe(2.68);
    expect(round2(10)).toBe(10);
  });
});

describe('the charge and the e-CF issued for it agree', () => {
  it('has the total the engine gives the same lines, whatever the lines', () => {
    for (let n = 0; n < 300; n++) {
      const amounts = Array.from(
        { length: 1 + (n % 5) },
        (_, i) => ((n * 37 + i * 101) % 90000) / 100 + 0.01,
      );
      for (const tax of ['itbis18', 'itbis16', 'itbis0', 'exempt'] as const) {
        expect(chargeTotals(amounts, tax).total, `${amounts.join(',')} ${tax}`).toBe(
          eCfTotal(amounts, tax),
        );
      }
    }
  });
});

describe('netForGross', () => {
  it('finds the net of a single line whose e-CF totals what was received', () => {
    expect(netForGross(118, 'itbis18')).toEqual({ net: 100, total: 118 });
    expect(netForGross(944, 'itbis18')).toEqual({ net: 800, total: 944 });
  });

  it('is the amount itself when nothing is added', () => {
    expect(netForGross(250.5, 'exempt')).toEqual({ net: 250.5, total: 250.5 });
    expect(netForGross(250.5, 'itbis0')).toEqual({ net: 250.5, total: 250.5 });
  });

  const cents = (amount: number) => Math.round(amount * 100);

  it('never misses by more than a centavo, and the e-CF engine says the same total', () => {
    let missed = 0;
    const tried = 28_000;
    for (let c = 1; c <= tried; c++) {
      const { net, total } = netForGross(c / 100, 'itbis18');
      expect(Math.abs(cents(total) - c)).toBeLessThanOrEqual(1);
      expect(eCfTotal([net], 'itbis18')).toBe(total);
      if (cents(total) !== c) missed++;
    }
    // About one amount in six cannot be hit exactly (a net of one more centavo adds 1 or 2).
    expect(missed).toBeGreaterThan(tried / 8);
    expect(missed).toBeLessThan(tried / 4);
  });

  it('takes the lower total when two are as near: an amount no net reaches costs the centavo below', () => {
    const unreachable = Array.from({ length: 400 }, (_, i) => i + 100).find(
      (c) => cents(netForGross(c / 100, 'itbis18').total) !== c,
    )!;

    expect(cents(netForGross(unreachable / 100, 'itbis18').total)).toBe(unreachable - 1);
  });
});
