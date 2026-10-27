/** The calendar date `instant` falls on in the Dominican Republic (UTC-4 all year), `YYYY-MM-DD`. */
export const dominicanDate = (instant: Date): string =>
  instant.toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
