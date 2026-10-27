import { ArrowRight, FileCheck2, KeyRound, Plug } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { MarketingPage } from '@/components/marketing/marketing-page';
import { Button } from '@/components/ui/button';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';

export const generateMetadata = metadataFor('home');

const FEATURES = [
  { key: 'types', icon: FileCheck2 },
  { key: 'signature', icon: KeyRound },
  { key: 'api', icon: Plug },
] as const;

const STEPS = ['setup', 'issue', 'track'] as const;

export default async function MarketingHomePage({ params }: PageProps<'/marketing/[locale]'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.home' });

  return (
    <MarketingPage page="home" locale={locale}>
      <section className="border-b bg-card">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6 sm:py-24">
          <p className="text-sm font-semibold tracking-wide text-primary-deep uppercase">
            {t('eyebrow')}
          </p>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            {t('title')}
          </h1>
          <p className="max-w-2xl text-lg text-pretty text-muted-foreground">{t('lead')}</p>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg" className="h-12">
              <Link href={marketingPath('contact', locale)}>{t('primaryCta')}</Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="h-12">
              <Link href={marketingPath('product', locale)}>
                {t('secondaryCta')}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          </div>
        </div>
      </section>

      <section className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight">{t('featuresTitle')}</h2>
        <ul className="grid gap-4 sm:grid-cols-3">
          {FEATURES.map(({ key, icon: Icon }) => (
            <li key={key} className="flex flex-col gap-3 rounded-xl border bg-card p-6 shadow-sm">
              <span className="flex size-10 items-center justify-center rounded-lg bg-secondary text-primary">
                <Icon className="size-5" aria-hidden />
              </span>
              <h3 className="font-semibold">{t(`features.${key}.title`)}</h3>
              <p className="text-sm text-muted-foreground">{t(`features.${key}.description`)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="border-y bg-card">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-16 sm:px-6">
          <h2 className="text-2xl font-semibold tracking-tight">{t('stepsTitle')}</h2>
          <ol className="grid gap-6 sm:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step} className="flex flex-col gap-2">
                <span
                  aria-hidden
                  className="flex size-9 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
                >
                  {index + 1}
                </span>
                <h3 className="font-semibold">{t(`steps.${step}.title`)}</h3>
                <p className="text-sm text-muted-foreground">{t(`steps.${step}.description`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto flex w-full max-w-6xl flex-col items-start gap-4 px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight">{t('ctaTitle')}</h2>
        <p className="max-w-2xl text-muted-foreground">{t('ctaDescription')}</p>
        <Button asChild size="lg" className="h-12">
          <Link href={marketingPath('contact', locale)}>{t('primaryCta')}</Link>
        </Button>
      </section>
    </MarketingPage>
  );
}
