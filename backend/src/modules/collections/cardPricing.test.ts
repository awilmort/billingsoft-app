import { describe, expect, it } from 'vitest';
import { cardQuote } from './cardPricing';

describe('card pricing', () => {
  it('charges the price and its ITBIS, and nothing for paying by card', () => {
    const product = { kind: 'plan' as const, description: 'Plan', amount: 530 };

    expect(cardQuote(product, 'itbis18')).toEqual({
      lines: [product],
      subtotal: 530,
      itbis: 95.4,
      total: 625.4,
    });
    expect(cardQuote(product, 'exempt')).toMatchObject({ itbis: 0, total: 530 });
  });
});
