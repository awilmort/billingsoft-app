import type { Metadata, Viewport } from 'next';
import type { Messages } from 'next-intl';
import { getTranslations } from 'next-intl/server';

/** The brand's Forest green (brand/BRAND.md): the browser chrome and the installed app's theme. */
export const BRAND_COLOR = '#1f6f4a';

/** Every surface's viewport. */
export const VIEWPORT: Viewport = {
  themeColor: BRAND_COLOR,
  width: 'device-width',
  initialScale: 1,
};

/** A signed-in surface page's `generateMetadata`: its title, in the visitor's language. */
export function titleFrom(key: keyof Messages['titles']) {
  return async (): Promise<Metadata> => ({ title: (await getTranslations('titles'))(key) });
}
