import {
  addMonths,
  dominicanDate,
  dominicanMidnight,
  monthsBetween,
} from '../../lib/dominicanTime';

/**
 * The cycles of a plan that is charged in advance: a plan that started on the day `anchorAt` is
 * charged in full that day (cycle 0) and again on the same day of every month after (cycle 1, 2…),
 * Dominican time, with no proration: what is not used is not credited, and a new plan starts new
 * cycles. The transactions of a cycle are those issued from its day to the day before the next.
 * No I/O, so each is tested directly.
 */

/** The day cycle `index` starts on, `YYYY-MM-DD`. */
export const cycleStartDate = (anchorAt: Date, index: number): string =>
  addMonths(dominicanDate(anchorAt), index);

/** The instant cycle `index` starts: midnight of its day. */
export const cycleStart = (anchorAt: Date, index: number): Date =>
  dominicanMidnight(cycleStartDate(anchorAt, index));

/** The cycle `index` and its end, which is the start of the next. */
export const cycleWindow = (anchorAt: Date, index: number): { start: Date; end: Date } => ({
  start: cycleStart(anchorAt, index),
  end: cycleStart(anchorAt, index + 1),
});

/** The cycle `now` is in: 0 on the day the plan started, or -1 before it. */
export function cycleIndexAt(anchorAt: Date, now: Date): number {
  const anchor = dominicanDate(anchorAt);
  const today = dominicanDate(now);
  let index = monthsBetween(anchor.slice(0, 7), today.slice(0, 7));
  while (index >= 0 && addMonths(anchor, index) > today) index--;
  while (addMonths(anchor, index + 1) <= today) index++;
  return index;
}

/** The day the cycle after the one `now` is in starts, `YYYY-MM-DD`: the day the plan is charged next. */
export const nextChargeDay = (anchorAt: Date, now: Date): string =>
  cycleStartDate(anchorAt, cycleIndexAt(anchorAt, now) + 1);
