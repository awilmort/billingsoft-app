import { LOCALES } from '@billingsoft/shared';
import type { MetadataRoute } from 'next';
import { languageAlternates } from '@/lib/marketing-metadata';
import { MARKETING_PAGES, marketingPath, type MarketingPage } from '@/lib/marketing-routes';
import { loadSurfaceOrigins } from '@/lib/surfaces';

const { marketing } = loadSurfaceOrigins();
const absolute = (path: string) => new URL(path, marketing).toString();

/** billingsoft.net/sitemap.xml: every marketing page, in every language, linked to each other. */
export default function sitemap(): MetadataRoute.Sitemap {
  const pages = Object.keys(MARKETING_PAGES) as MarketingPage[];
  return pages.flatMap((page) => {
    const languages = Object.fromEntries(
      Object.entries(languageAlternates(page)).map(([lang, path]) => [lang, absolute(path)]),
    );
    return LOCALES.map((locale) => ({
      url: absolute(marketingPath(page, locale)),
      changeFrequency: 'monthly' as const,
      priority: page === 'home' ? 1 : 0.7,
      alternates: { languages },
    }));
  });
}
