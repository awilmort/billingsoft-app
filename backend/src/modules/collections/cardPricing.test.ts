import { describe, expect, it } from 'vitest';
import { cardFeeOn, cardQuote } from './cardPricing';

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

describe('the fee on a charge paid by card', () => {
  const charge = (lines: number[], tax: 'exempt' | 'itbis18', paid = 0) => {
    const subtotal = lines.reduce((sum, amount) => sum + amount, 0);
    const total = tax === 'itbis18' ? Math.round(subtotal * 118) / 100 : subtotal;
    return {
      lines: lines.map((amount) => ({ kind: 'plan', amount })),
      subtotal,
      total,
      balance: total - paid,
      tax,
    };
  };

  it('is the fee of the whole charge, which the payer adds to the balance', () => {
    // RD$1,500 with no ITBIS: 4.9% of (1,500 + fee) plus RD$24 is the fee.
    const { net, gross } = cardFeeOn(charge([1500], 'exempt'), FEE);

    expect(net).toBe(gross);
    expect(net).toBeCloseTo(((0.049 * 1500 + 24) / (1 - 0.049)), 1);
    // What the processor keeps of what the card is charged is the fee, to the centavo.
    expect(Math.abs((1500 + gross) * 0.049 + 24 - gross)).toBeLessThan(0.02);
  });

  it('with ITBIS makes the lines and the fee come to the balance plus the fee’s gross, exactly', () => {
    const whole = charge([1500, 332.5], 'itbis18');
    const { net, gross } = cardFeeOn(whole, FEE);

    expect(gross).toBeGreaterThan(net);
    const total = whole.lines.reduce((sum, line) => sum + line.amount, net);
    expect(Math.round(total * 118) / 100).toBeCloseTo(whole.total + gross, 2);
  });

  it('is on what is still owed when part was paid', () => {
    const partly = cardFeeOn(charge([1500], 'exempt', 1000), FEE);
    const whole = cardFeeOn(charge([1500], 'exempt'), FEE);

    expect(partly.gross).toBeLessThan(whole.gross);
    expect(partly.net).toBeCloseTo((0.049 * 500 + 24) / (1 - 0.049), 1);
  });

  it('is nothing for a charge made for a card payment, which has its fee already', () => {
    const renewal = charge([475], 'exempt');
    renewal.lines.push({ kind: 'fee', amount: 54.63 });

    expect(cardFeeOn(renewal, FEE)).toEqual({ net: 0, gross: 0 });
  });

  it('is nothing when the processor charges nothing', () => {
    expect(cardFeeOn(charge([1500], 'exempt'), { percent: 0, fixed: 0 })).toEqual({
      net: 0,
      gross: 0,
    });
  });
});
