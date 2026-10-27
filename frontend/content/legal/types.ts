import type { Locale } from '@billingsoft/shared';

export interface LegalSection {
  heading: string;
  paragraphs: readonly string[];
}

/** A legal page's text in every language, and the date it last changed (ISO, `YYYY-MM-DD`). */
export type LegalDocument = { updated: string } & Readonly<Record<Locale, readonly LegalSection[]>>;
