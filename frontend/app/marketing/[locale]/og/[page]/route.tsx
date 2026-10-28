import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOCALES } from '@billingsoft/shared';
import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { MARKETING_PAGES, type MarketingPage } from '@/lib/marketing-routes';
import { resolveLocale } from '@/lib/i18n';

export const dynamic = 'force-static';
export const dynamicParams = false;

/** One image per page and language, rendered at build time. */
export function generateStaticParams() {
  return LOCALES.flatMap((locale) =>
    Object.keys(MARKETING_PAGES).map((page) => ({ locale, page })),
  );
}

const SIZE = { width: 1200, height: 630 };

/** The brand's colors (brand/BRAND.md): images cannot read the stylesheet's tokens. */
const DEEP_LEAF = '#0f2a1e';
const FOREST = '#1f6f4a';
const LIME = '#a3d65c';
const WHITE = '#ffffff';
const MUTED_ON_DEEP = '#c8d9cf';

/** The reversed logo (for dark backgrounds), outlined, so it needs no font. */
const LOGO = `data:image/svg+xml;base64,${(
  await readFile(join(process.cwd(), 'public/brand/billingsoft-logo-horizontal-reversed.svg'))
).toString('base64')}`;

/** The logo's leaf as a decoration: a square with its top-left and bottom-right corners rounded. */
function Leaf({ size, color, style }: { size: number; color: string; style: object }) {
  return (
    <div
      style={{
        position: 'absolute',
        width: size,
        height: size,
        background: color,
        borderTopLeftRadius: size / 2,
        borderBottomRightRadius: size / 2,
        ...style,
      }}
    />
  );
}

/**
 * A marketing page's Open Graph image (the card shown when a link is shared): the logo and the
 * page's title, in its language. Served at `/og/<page>` and `/en/og/<page>`.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext<'/marketing/[locale]/og/[page]'>,
) {
  const { locale: rawLocale, page } = await params;
  const locale = resolveLocale(rawLocale);
  const t = await getTranslations({
    locale,
    namespace: `marketing.meta.${page as MarketingPage}`,
  });
  const tagline = await getTranslations({ locale, namespace: 'marketing.footer' });
  const home = await getTranslations({ locale, namespace: 'marketing.home' });
  // The home page's meta title already carries the tagline; its card shows the headline instead.
  const title = page === 'home' ? home('title') : t('title');

  return new ImageResponse(
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 80,
        background: DEEP_LEAF,
        color: WHITE,
      }}
    >
      <Leaf size={420} color={FOREST} style={{ right: -110, bottom: -130 }} />
      <Leaf size={96} color={LIME} style={{ right: 300, top: 90 }} />
      {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain elements. */}
      <img src={LOGO} alt="" width={303} height={70} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 860 }}>
        <div style={{ fontSize: 64, fontWeight: 600, lineHeight: 1.1 }}>{title}</div>
        <div style={{ fontSize: 32, color: MUTED_ON_DEEP }}>{tagline('tagline')}</div>
      </div>
    </div>,
    SIZE,
  );
}
