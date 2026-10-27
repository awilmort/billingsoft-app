import { describe, expect, it } from 'vitest';
import { formatAmount } from './ecf';

describe('formatAmount', () => {
  it.each([
    ['0.00', '0.00'],
    ['950.5', '950.50'],
    ['2500.00', '2,500.00'],
    ['1234567.89', '1,234,567.89'],
    ['333.3333', '333.3333'],
  ])('prints %s as %s', (amount, printed) => {
    expect(formatAmount(amount)).toBe(printed);
  });
});
