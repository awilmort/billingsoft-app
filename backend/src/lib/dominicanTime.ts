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
