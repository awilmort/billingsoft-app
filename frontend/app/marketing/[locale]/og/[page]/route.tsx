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

/**
 * A marketing page's Open Graph image (the card shown when a link is shared): the brand's mark and
 * the page's title, in its language. Served at `/og/<page>` and `/en/og/<page>`.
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

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 80,
        background: '#f5f7fa',
        color: '#0f2233',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
        <div
          style={{
            width: 88,
            height: 88,
            borderRadius: 20,
            background: '#1d5b8c',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 56,
            fontWeight: 700,
          }}
        >
          B
        </div>
        <div style={{ fontSize: 48, fontWeight: 600 }}>BillingSoft</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div style={{ fontSize: 64, fontWeight: 600, lineHeight: 1.1 }}>{t('title')}</div>
        <div style={{ fontSize: 32, color: '#4b5e70' }}>{tagline('tagline')}</div>
      </div>
    </div>,
    SIZE,
  );
}
