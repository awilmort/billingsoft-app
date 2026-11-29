import { describe, expect, it } from 'vitest';
import { cycleIndexAt, cycleStart, cycleStartDate, cycleWindow } from './cycles';

/** 13 November 2026, 11:00 in Santo Domingo. */
const ANCHOR = new Date('2026-11-13T15:00:00Z');

describe('cycleStartDate', () => {
  it('is the same day of each month after the plan started', () => {
    expect([0, 1, 2, 3].map((index) => cycleStartDate(ANCHOR, index))).toEqual([
      '2026-11-13',
      '2026-12-13',
      '2027-01-13',
      '2027-02-13',
    ]);
  });

  it('counts the day in Dominican time, not UTC', () => {
    // 02:00 UTC on the 14th is 22:00 on the 13th in Santo Domingo.
    expect(cycleStartDate(new Date('2026-11-14T02:00:00Z'), 0)).toBe('2026-11-13');
  });

  it('keeps to the last day of a shorter month, and returns to the day when it can', () => {
    const anchor = new Date('2026-01-31T15:00:00Z');
    expect([0, 1, 2, 3].map((index) => cycleStartDate(anchor, index))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });
});

describe('cycleWindow', () => {
  it('runs from midnight of one start to midnight of the next', () => {
    const { start, end } = cycleWindow(ANCHOR, 1);

    expect(start).toEqual(cycleStart(ANCHOR, 1));
    expect(start.toISOString()).toBe('2026-12-13T04:00:00.000Z');
    expect(end.toISOString()).toBe('2027-01-13T04:00:00.000Z');
  });
});

describe('cycleIndexAt', () => {
  it.each([
    ['2026-11-13T16:00:00Z', 0],
    ['2026-12-13T03:59:00Z', 0],
    ['2026-12-13T04:00:00Z', 1],
    ['2027-02-12T20:00:00Z', 2],
    ['2027-02-13T05:00:00Z', 3],
  ])('puts %s in cycle %i', (now, index) => {
    expect(cycleIndexAt(ANCHOR, new Date(now))).toBe(index);
  });

  it('is -1 before the plan started', () => {
    expect(cycleIndexAt(ANCHOR, new Date('2026-11-10T15:00:00Z'))).toBe(-1);
  });

  it('agrees with the window: now is always inside the cycle it is in', () => {
    for (let days = 0; days < 800; days += 7) {
      const now = new Date(ANCHOR.getTime() + days * 24 * 60 * 60 * 1000);
      const { start, end } = cycleWindow(ANCHOR, cycleIndexAt(ANCHOR, now));
      expect(start.getTime() <= now.getTime() && now.getTime() < end.getTime()).toBe(true);
    }
  });
});
