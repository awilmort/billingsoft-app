/**
 * CSV as RFC 4180 writes it (comma-separated, CRLF-terminated, quoted where needed), safe to open
 * in a spreadsheet: a field a user typed is never read as a formula (OWASP "CSV injection").
 */

/** Opens a CSV so that spreadsheets read it as UTF-8 (accents, `ñ`) rather than guessing. */
export const CSV_BYTE_ORDER_MARK = '﻿';

/** One field: prefixed with `'` when a spreadsheet would run it, quoted when it must be. */
export function csvField(value: string): string {
  const inert = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(inert) ? `"${inert.replace(/"/g, '""')}"` : inert;
}

/** One record, its absent fields empty. */
export const csvRow = (fields: readonly (string | undefined)[]): string =>
  `${fields.map((field) => csvField(field ?? '')).join(',')}\r\n`;
