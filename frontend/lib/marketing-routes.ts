import { DEFAULT_LOCALE, type Locale } from '@billingsoft/shared';

/**
 * The marketing site's pages. The key names the page's messages (`marketing.meta.<key>`); the slug
 * is both its public path and its folder under `app/marketing/[locale]/`. Slugs are the same in
 * both languages — Spanish at the root, English under `/en` (`/precios`, `/en/precios`) — so a
 * page has exactly one URL per language.
 */
export const MARKETING_PAGES = {
  home: '/',
  product: '/producto',
  pricing: '/precios',
  trial: '/prueba-gratis',
  about: '/nosotros',
  contact: '/contacto',
  terms: '/terminos',
  privacy: '/privacidad',
} as const;

export type MarketingPage = keyof typeof MARKETING_PAGES;

const ENGLISH_PREFIX = '/en';

/** The public path of `page` in `locale`. */
export function marketingPath(page: MarketingPage, locale: Locale): string {
  const slug = MARKETING_PAGES[page];
  if (locale === DEFAULT_LOCALE) return slug;
  return slug === '/' ? ENGLISH_PREFIX : `${ENGLISH_PREFIX}${slug}`;
}

/**
 * The internal path under `app/marketing/[locale]/` that renders a public marketing path:
 * `/precios` → `/marketing/es/precios`, `/en/precios` → `/marketing/en/precios`. Anything else
 * lands on a path no page matches (a 404), never on a second URL for an existing page:
 * `/es/precios` → `/marketing/es/es/precios`.
 */
export function marketingInternalPath(pathname: string): string {
  const english = pathname === ENGLISH_PREFIX || pathname.startsWith(`${ENGLISH_PREFIX}/`);
  const rest = english ? pathname.slice(ENGLISH_PREFIX.length) : pathname;
  const locale: Locale = english ? 'en' : DEFAULT_LOCALE;
  return `/marketing/${locale}${rest === '/' ? '' : rest}`;
}
