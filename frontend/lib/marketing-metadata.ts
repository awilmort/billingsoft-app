import { LOCALES, type Locale } from '@billingsoft/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { resolveLocale } from '@/lib/i18n';
import { marketingPath, type MarketingPage } from '@/lib/marketing-routes';

/** The `hreflang` of each locale: the Spanish pages are the Dominican Republic's. */
const HREFLANG: Readonly<Record<Locale, string>> = { es: 'es-DO', en: 'en' };
const OPEN_GRAPH_LOCALE: Readonly<Record<Locale, string>> = { es: 'es_DO', en: 'en_US' };

/** Every language version of `page`, keyed by hreflang, plus `x-default` (Spanish). */
export function languageAlternates(page: MarketingPage): Record<string, string> {
  return {
    ...Object.fromEntries(LOCALES.map((locale) => [HREFLANG[locale], marketingPath(page, locale)])),
    'x-default': marketingPath(page, 'es'),
  };
}

/** Where `page`'s Open Graph image is served (app/marketing/[locale]/og/[page]). */
export function openGraphImagePath(page: MarketingPage, locale: Locale): string {
  return `${locale === 'es' ? '' : '/en'}/og/${page}`;
}

/**
 * A marketing page's metadata: title and description in its language, its canonical URL, its
 * other-language version (`hreflang`), and an Open Graph card with its own image. Relative URLs
 * resolve against the marketing origin (`metadataBase` in the marketing layout).
 */
export async function marketingMetadata(page: MarketingPage, locale: Locale): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: `marketing.meta.${page}` });
  const title = t('title');
  const description = t('description');
  const url = marketingPath(page, locale);
  return {
    // The home page's title is complete already; the others take the layout's " · BillingSoft".
    title: page === 'home' ? { absolute: title } : title,
    description,
    alternates: { canonical: url, languages: languageAlternates(page) },
    openGraph: {
      type: 'website',
      siteName: 'BillingSoft',
      locale: OPEN_GRAPH_LOCALE[locale],
      url,
      title,
      description,
      images: [{ url: openGraphImagePath(page, locale), width: 1200, height: 630, alt: title }],
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

/** A marketing page's `generateMetadata`, from its `[locale]` segment. */
export function metadataFor(page: MarketingPage) {
  return async ({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> =>
    marketingMetadata(page, resolveLocale((await params).locale));
}
