/** The calendar date `instant` falls on in the Dominican Republic (UTC-4 all year), `YYYY-MM-DD`. */
export const dominicanDate = (instant: Date): string =>
  instant.toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });

/** The Dominican Republic is UTC-4 all year, so a local midnight is a fixed UTC offset away. */
const DOMINICAN_OFFSET = '-04:00';

/**
 * The calendar month `instant` falls in, in Dominican time: from its first midnight to the next
 * month's (`end` is exclusive).
 */
export function dominicanMonth(instant: Date): { start: Date; end: Date } {
  const [year, month] = dominicanDate(instant).split('-').map(Number) as [number, number];
  const midnightOf = (y: number, m: number) =>
    new Date(
      `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01T00:00:00${DOMINICAN_OFFSET}`,
    );
  return month === 12
    ? { start: midnightOf(year, 12), end: midnightOf(year + 1, 1) }
    : { start: midnightOf(year, month), end: midnightOf(year, month + 1) };
}

/** The month `instant` falls in, in Dominican time, as `YYYY-MM`. */
export const dominicanPeriod = (instant: Date): string => dominicanDate(instant).slice(0, 7);

/** The month `period` (`YYYY-MM`) spans in Dominican time: from its first midnight to the next's. */
export function periodBounds(period: string): { start: Date; end: Date } {
  return dominicanMonth(new Date(`${period}-15T12:00:00${DOMINICAN_OFFSET}`));
}

/** The month before `period` (`YYYY-MM`). */
export function previousPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number) as [number, number];
  return month === 1
    ? `${String(year - 1).padStart(4, '0')}-12`
    : `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

/** The first instant of the Dominican day after the one `instant` falls on. */
export const nextDominicanMidnight = (instant: Date): Date =>
  new Date(`${addDays(dominicanDate(instant), 1)}T00:00:00${DOMINICAN_OFFSET}`);

/** Whole months from `from` to `to` (`YYYY-MM`): negative when `to` is earlier. */
export function monthsBetween(from: string, to: string): number {
  const index = (period: string) => {
    const [year, month] = period.split('-').map(Number) as [number, number];
    return year * 12 + month - 1;
  };
  return index(to) - index(from);
}

/** `YYYY-MM-DD` plus `days`. */
export function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/**
 * `date` (`YYYY-MM-DD`) plus `months`, on the same day of the month, or the last day of a shorter
 * one: 31 January plus one month is 28 (or 29) February, and plus two is 31 March. Counting from
 * the original date each time, never from the previous result, keeps an anniversary on its day.
 */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

/** The first instant of the Dominican day `date` (`YYYY-MM-DD`). */
export const dominicanMidnight = (date: string): Date =>
  new Date(`${date}T00:00:00${DOMINICAN_OFFSET}`);

/** Whole days from `from` to `to` (`YYYY-MM-DD`): negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
