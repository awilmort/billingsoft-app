import {
  addMonths,
  dominicanDate,
  dominicanMidnight,
  dominicanPeriod,
  periodBounds,
  previousPeriod,
} from '../../lib/dominicanTime';
import { cycleStartDate } from './cycles';

/**
 * Where an Organization's transactions are counted, which is not where it is charged. Charging
 * follows the anniversary of the plan (`cycles.ts`); transactions are counted by calendar month
 * (Dominican time): everyone's quota starts again on the 1st, whatever day its plan is charged, and
 * the first month of a plan, which may be a few days long, has the whole plan's transactions. No
 * I/O, so each is tested directly.
 */

export interface UsageWindow {
  start: Date;
  /** Exclusive. */
  end: Date;
}

/**
 * The window in which a plan that started on the day of `startedAt` counts the transactions of
 * `period` (`YYYY-MM`): the month, or from the day the plan started if that is later, so a plan
 * never counts what was issued before it (the free trial's documents are not in it either way).
 * `until`, when the plan ended or was replaced within the month, cuts it there: a window that
 * would end before it starts is empty.
 */
export function usageWindow(startedAt: Date, period: string, until?: Date): UsageWindow {
  const month = periodBounds(period);
  const planStart = dominicanMidnight(dominicanDate(startedAt));
  const start = planStart > month.start ? planStart : month.start;
  const end = until && until < month.end ? until : month.end;
  return { start, end: end > start ? end : start };
}

/** The window of the month `now` falls in, for a plan that started on the day of `startedAt`. */
export const quotaWindow = (startedAt: Date, now: Date): UsageWindow =>
  usageWindow(startedAt, dominicanPeriod(now));

/** The month after `period` (`YYYY-MM`). */
export const nextPeriod = (period: string): string => addMonths(`${period}-01`, 1).slice(0, 7);

/** The months from `first` to `last`, both `YYYY-MM` and included; none when `last` is before. */
export function periodsFrom(first: string, last: string): string[] {
  const periods: string[] = [];
  for (let period = first; period <= last; period = nextPeriod(period)) periods.push(period);
  return periods;
}

/**
 * The month whose extra transactions the charge of cycle `index` carries: the calendar month before
 * the day that cycle starts, which is over by then. The first charge carries none. Consecutive
 * charges carry consecutive months, so each month is charged once.
 */
export const extrasPeriodOf = (anchorAt: Date, index: number): string | null =>
  index === 0 ? null : previousPeriod(cycleStartDate(anchorAt, index).slice(0, 7));
