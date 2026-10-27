import { DEFAULT_LOCALE, localeSchema, type Locale } from '@billingsoft/shared';

/**
 * The signed-in surfaces' language choice (the language switcher), kept for a year. The marketing
 * site takes its language from the URL instead (`/en/...`), so it stays static and indexable.
 */
export const LOCALE_COOKIE = 'NEXT_LOCALE';
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** The `<html lang>` of each locale: the product's Spanish is the Dominican Republic's. */
export const HTML_LANG: Readonly<Record<Locale, string>> = { es: 'es-DO', en: 'en' };

/** `value` if it names an offered locale, otherwise the default (Spanish). */
export function resolveLocale(value: unknown): Locale {
  const parsed = localeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_LOCALE;
}
