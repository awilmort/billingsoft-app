import { describe, expect, it } from 'vitest';
import { dominicanDate } from './dominicanTime';

describe('dominicanDate', () => {
  it.each([
    ['2026-10-22T03:59:59Z', '2026-10-21'],
    ['2026-10-22T04:00:00Z', '2026-10-22'],
    ['2026-12-31T23:30:00Z', '2026-12-31'],
  ])('dates %s as %s, four hours behind UTC', (instant, date) => {
    expect(dominicanDate(new Date(instant))).toBe(date);
  });
});
