import { z } from 'zod';

/** The languages BillingSoft is offered in: Spanish (the default) and English. */
export const LOCALES = ['es', 'en'] as const;

export const localeSchema = z.enum(LOCALES);

export type Locale = z.infer<typeof localeSchema>;

export const DEFAULT_LOCALE = 'es' satisfies Locale;
