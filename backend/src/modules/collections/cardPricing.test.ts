import { describe, expect, it } from 'vitest';
import { cardQuote } from './cardPricing';

const FEE = { percent: 4.9, fixed: 24 };

describe('card pricing', () => {
  it('charges the customer the processor fee, so BillingSoft keeps the price', () => {
    const quote = cardQuote({ kind: 'plan', description: 'Plan', amount: 475 }, 'itbis18', FEE);
    expect(quote.lines.map((line) => [line.kind, line.amount])).toEqual([
      ['plan', 475],
      ['fee', 54.63],
    ]);
    expect(quote.subtotal).toBe(529.63);
    expect(quote.itbis).toBe(95.33);
    expect(quote.total).toBe(624.96);

    // What the processor keeps of the total is what the fee line says, to the centavo.
    const cut = (quote.total * FEE.percent) / 100 + FEE.fixed;
    expect(Math.abs(cut - 54.63)).toBeLessThan(0.02);
    // And what is left is the price and its ITBIS, never less.
    expect(quote.total - cut).toBeGreaterThanOrEqual(475 + 85.5 - 0.02);
  });

  it('adds no line when the processor charges nothing', () => {
    const quote = cardQuote({ kind: 'pack', description: 'Pack', amount: 100 }, 'itbis18', {
      percent: 0,
      fixed: 0,
    });
    expect(quote.lines).toHaveLength(1);
    expect(quote.total).toBe(118);
  });

  it('works without ITBIS', () => {
    const quote = cardQuote({ kind: 'plan', description: 'Plan', amount: 800 }, 'exempt', FEE);
    expect(quote.itbis).toBe(0);
    expect(quote.total).toBe(quote.subtotal);
    expect(quote.total).toBeGreaterThan(800);
  });

  it('totals the lines it lists', () => {
    for (const amount of [47.5, 123.45, 800, 1500, 14_250]) {
      const quote = cardQuote({ kind: 'pack', description: 'Pack', amount }, 'itbis18', FEE);
      const subtotal = quote.lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
      expect(Math.round(quote.subtotal * 100)).toBe(subtotal);
    }
  });
});
