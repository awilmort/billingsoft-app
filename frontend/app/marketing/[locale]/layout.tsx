import { LOCALES } from '@billingsoft/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RootDocument } from '@/components/root-document';
import { HTML_LANG, resolveLocale } from '@/lib/i18n';
import { VIEWPORT } from '@/lib/metadata';
import { loadSurfaceOrigins } from '@/lib/surfaces';

const { marketing } = loadSurfaceOrigins();

/** Both languages are prerendered at build time; any other value is a 404. */
export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}
export const dynamicParams = false;

/** billingsoft.net: the public site, and the only surface search engines may index. */
export const metadata: Metadata = {
  metadataBase: new URL(marketing),
  title: { default: 'BillingSoft', template: '%s · BillingSoft' },
  robots: { index: true, follow: true },
};

export const viewport = VIEWPORT;

/** schema.org Organization data, so search engines know whose site this is. */
async function OrganizationStructuredData({ locale }: { locale: 'es' | 'en' }) {
  const t = await getTranslations({ locale, namespace: 'marketing.footer' });
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'BillingSoft',
    url: marketing,
    logo: `${marketing}/icon-512.png`,
    description: t('tagline'),
    areaServed: { '@type': 'Country', name: 'República Dominicana' },
  };
  return (
    <script
      type="application/ld+json"
      // Escaped so no value can close the script element.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }}
    />
  );
}

export default async function MarketingLayout({
  children,
  params,
}: LayoutProps<'/marketing/[locale]'>) {
  const locale = resolveLocale((await params).locale);
  return (
    <RootDocument lang={HTML_LANG[locale]}>
      {children}
      <OrganizationStructuredData locale={locale} />
    </RootDocument>
  );
}
