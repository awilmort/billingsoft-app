import { describe, expect, it } from 'vitest';
import { addMonths, daysBetween, dominicanMidnight } from './dominicanTime';

describe('anniversary arithmetic', () => {
  it('keeps the day of the month', () => {
    expect(addMonths('2026-11-17', 1)).toBe('2026-12-17');
    expect(addMonths('2026-11-17', 12)).toBe('2027-11-17');
    expect(addMonths('2026-12-05', 1)).toBe('2027-01-05');
  });

  it('falls on the last day of a shorter month, and comes back from the original date', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonths('2026-08-31', 1)).toBe('2026-09-30');
  });

  it('counts back too', () => {
    expect(addMonths('2026-03-15', -1)).toBe('2026-02-15');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
  });

  it('places a date at its Dominican midnight and counts days between dates', () => {
    expect(dominicanMidnight('2026-11-17').toISOString()).toBe('2026-11-17T04:00:00.000Z');
    expect(daysBetween('2026-11-17', '2026-12-17')).toBe(30);
    expect(daysBetween('2026-12-17', '2026-11-17')).toBe(-30);
  });
});
