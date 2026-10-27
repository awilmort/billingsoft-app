'use client';

import { useFormatter } from 'next-intl';

/** Where every moment the dashboard shows is told: DGII's, and its users', time. */
export const DOMINICAN_TIME_ZONE = 'America/Santo_Domingo';

/** Formats a calendar date (`YYYY-MM-DD`) as the reader's language writes it. */
export function useCalendarDate() {
  const format = useFormatter();
  return (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
}

/**
 * Formats an instant (ISO 8601) as the reader's language writes a date in Dominican time, with the
 * time of day when `time` is set.
 */
export function useMoment() {
  const format = useFormatter();
  return (iso: string, { time = false } = {}) =>
    format.dateTime(new Date(iso), {
      dateStyle: 'medium',
      ...(time && { timeStyle: 'short' }),
      timeZone: DOMINICAN_TIME_ZONE,
    });
}
