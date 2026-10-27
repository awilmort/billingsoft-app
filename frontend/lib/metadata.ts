import type { Metadata, Viewport } from 'next';
import type { Messages } from 'next-intl';
import { getTranslations } from 'next-intl/server';

/** Every surface's viewport: the brand's deep blue for the browser chrome. */
export const VIEWPORT: Viewport = {
  themeColor: '#1d5b8c',
  width: 'device-width',
  initialScale: 1,
};

/** A signed-in surface page's `generateMetadata`: its title, in the visitor's language. */
export function titleFrom(key: keyof Messages['titles']) {
  return async (): Promise<Metadata> => ({ title: (await getTranslations('titles'))(key) });
}
