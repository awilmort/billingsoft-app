import { locale as marketingLocale } from 'next/root-params';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { MarketingPage } from '@/components/marketing/marketing-page';
import { Button } from '@/components/ui/button';
import { resolveLocale } from '@/lib/i18n';
import { marketingPath } from '@/lib/marketing-routes';

/** The marketing site's 404, inside its frame and in the language of the URL. */
export default async function MarketingNotFound() {
  const locale = resolveLocale(await marketingLocale());
  const t = await getTranslations({ locale, namespace: 'marketing.notFound' });
  return (
    <MarketingPage page="home" locale={locale}>
      <section className="mx-auto flex w-full max-w-3xl flex-col items-start gap-4 px-4 py-24 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
        <Button asChild className="h-11">
          <Link href={marketingPath('home', locale)}>{t('home')}</Link>
        </Button>
      </section>
    </MarketingPage>
  );
}
