import { describe, expect, it } from 'vitest';
import { formatPesos } from './money';

describe('formatPesos', () => {
  it.each([
    [475, 'RD$475'],
    [5130, 'RD$5,130'],
    [16200, 'RD$16,200'],
    [427.5, 'RD$427.50'],
    [1.58, 'RD$1.58'],
    [0, 'RD$0'],
  ])('writes %d as %s', (amount, text) => {
    expect(formatPesos(amount)).toBe(text);
  });
});
