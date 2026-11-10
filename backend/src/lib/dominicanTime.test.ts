import { describe, expect, it } from 'vitest';
import { dominicanDate, dominicanMonth } from './dominicanTime';

describe('dominicanDate', () => {
  it.each([
    ['2026-10-22T03:59:59Z', '2026-10-21'],
    ['2026-10-22T04:00:00Z', '2026-10-22'],
    ['2026-12-31T23:30:00Z', '2026-12-31'],
  ])('dates %s as %s, four hours behind UTC', (instant, date) => {
    expect(dominicanDate(new Date(instant))).toBe(date);
  });
});

describe('dominicanMonth', () => {
  it.each([
    ['2026-11-15T12:00:00Z', '2026-11-01T04:00:00.000Z', '2026-12-01T04:00:00.000Z'],
    ['2026-12-31T23:30:00Z', '2026-12-01T04:00:00.000Z', '2027-01-01T04:00:00.000Z'],
    ['2026-02-10T00:00:00Z', '2026-02-01T04:00:00.000Z', '2026-03-01T04:00:00.000Z'],
  ])('puts %s in the month from %s to %s', (instant, start, end) => {
    const month = dominicanMonth(new Date(instant));
    expect([month.start.toISOString(), month.end.toISOString()]).toEqual([start, end]);
  });

  it('is still the old month in the Dominican evening of its last day, already the next in UTC', () => {
    const month = dominicanMonth(new Date('2026-11-01T02:00:00Z'));
    expect(month.start.toISOString()).toBe('2026-10-01T04:00:00.000Z');
  });

  it('starts the new month at Dominican midnight, not UTC midnight', () => {
    expect(dominicanMonth(new Date('2026-11-01T03:59:59Z')).end.toISOString()).toBe(
      '2026-11-01T04:00:00.000Z',
    );
    expect(dominicanMonth(new Date('2026-11-01T04:00:00Z')).start.toISOString()).toBe(
      '2026-11-01T04:00:00.000Z',
    );
  });
});
