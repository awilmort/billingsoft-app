import { describe, expect, it } from 'vitest';
import { cycleStartDate } from './cycles';
import { extrasPeriodOf, quotaWindow, usageWindow } from './usageMonths';

const at = (iso: string) => new Date(iso);
/** 13 November 2026, 00:00 in Santo Domingo. */
const STARTED = at('2026-11-13T04:00:00Z');

describe('quotaWindow', () => {
  it('is the calendar month, whatever day the plan is charged', () => {
    const window = quotaWindow(STARTED, at('2026-12-20T15:00:00Z'));
    expect(window.start.toISOString()).toBe('2026-12-01T04:00:00.000Z');
    expect(window.end.toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });

  it('starts again at Dominican midnight on the 1st', () => {
    expect(quotaWindow(STARTED, at('2026-12-01T03:59:59Z')).start.toISOString()).toBe(
      '2026-11-13T04:00:00.000Z',
    );
    expect(quotaWindow(STARTED, at('2026-12-01T04:00:00Z')).start.toISOString()).toBe(
      '2026-12-01T04:00:00.000Z',
    );
  });

  it('gives the first month, which may be a few days long, from the day the plan started', () => {
    const window = quotaWindow(STARTED, at('2026-11-20T15:00:00Z'));
    expect(window.start.toISOString()).toBe('2026-11-13T04:00:00.000Z');
    expect(window.end.toISOString()).toBe('2026-12-01T04:00:00.000Z');
  });

  it('counts the day the plan started in Dominican time, not UTC', () => {
    // 02:00 UTC on the 14th is 22:00 on the 13th in Santo Domingo.
    const window = quotaWindow(at('2026-11-14T02:00:00Z'), at('2026-11-20T15:00:00Z'));
    expect(window.start.toISOString()).toBe('2026-11-13T04:00:00.000Z');
  });

  it('is the whole month for a plan that started on its 1st', () => {
    const window = quotaWindow(at('2026-11-01T04:00:00Z'), at('2026-11-20T15:00:00Z'));
    expect(window.start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
  });

  it('is monthly even for a year paid at once, with no clamping of a 31st', () => {
    const window = quotaWindow(at('2026-01-31T04:00:00Z'), at('2027-02-28T16:00:00Z'));
    expect(window.start.toISOString()).toBe('2027-02-01T04:00:00.000Z');
    expect(window.end.toISOString()).toBe('2027-03-01T04:00:00.000Z');
  });

  it('spans a year end', () => {
    const window = quotaWindow(STARTED, at('2026-12-31T20:00:00Z'));
    expect(window.end.toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });
});

describe('usageWindow', () => {
  it('is cut where the plan ended or was replaced within the month', () => {
    const until = at('2026-12-10T04:00:00Z');
    const window = usageWindow(STARTED, '2026-12', until);
    expect(window.start.toISOString()).toBe('2026-12-01T04:00:00.000Z');
    expect(window.end).toEqual(until);
  });

  it('is empty for a month before the plan started, or after it ended', () => {
    const before = usageWindow(STARTED, '2026-10');
    expect(before.end.getTime()).toBe(before.start.getTime());
    const after = usageWindow(STARTED, '2027-01', at('2026-12-10T04:00:00Z'));
    expect(after.end.getTime()).toBe(after.start.getTime());
  });

  it('keeps the month’s end when the plan ends later', () => {
    const window = usageWindow(STARTED, '2026-12', at('2027-03-10T04:00:00Z'));
    expect(window.end.toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });
});

describe('extrasPeriodOf', () => {
  it('carries none on the first charge', () => {
    expect(extrasPeriodOf(STARTED, 0)).toBeNull();
  });

  it('is the calendar month before the day the cycle starts', () => {
    expect([1, 2, 3].map((index) => extrasPeriodOf(STARTED, index))).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
  });

  it('follows a 31st into shorter months', () => {
    const anchor = at('2026-01-31T04:00:00Z');
    expect([1, 2, 3].map((index) => extrasPeriodOf(anchor, index))).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
    ]);
  });

  it('is the month just over for a plan charged on the 1st', () => {
    expect(extrasPeriodOf(at('2026-11-01T04:00:00Z'), 1)).toBe('2026-11');
  });

  it('charges every month once, in order, whatever the day: none repeated, none skipped', () => {
    for (const day of ['2026-01-01', '2026-01-15', '2026-01-29', '2026-01-31', '2026-03-31']) {
      const anchor = new Date(`${day}T04:00:00Z`);
      const periods = Array.from({ length: 26 }, (_, index) => extrasPeriodOf(anchor, index + 1));
      const [first] = periods;
      periods.forEach((period, index) => {
        const [year, month] = first!.split('-').map(Number) as [number, number];
        const total = year * 12 + month - 1 + index;
        const expected = `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
        expect(period).toBe(expected);
      });
      // And the month a charge carries is always over when that charge's cycle starts.
      periods.forEach((period, index) => {
        expect(period! < cycleStartDate(anchor, index + 1).slice(0, 7)).toBe(true);
      });
    }
  });
});
