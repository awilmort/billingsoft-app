import { Check } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { Button } from '@/components/ui/button';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';

export const generateMetadata = metadataFor('pricing');

/** No prices are published yet: each plan is quoted by volume. */
const PLANS = {
  app: ['issue', 'users', 'storage'],
  api: ['everythingInApp', 'api', 'keys'],
  firms: ['everythingInApi', 'organizations', 'onboarding'],
} as const;

const INCLUDED = ['support', 'updates', 'security'] as const;

export default async function PricingPage({ params }: PageProps<'/marketing/[locale]/precios'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.pricing' });

  return (
    <MarketingPage page="pricing" locale={locale}>
      <PageIntro title={t('title')} lead={t('lead')} />
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-4 py-16 sm:px-6">
        <ul className="grid gap-4 md:grid-cols-3">
          {(Object.keys(PLANS) as (keyof typeof PLANS)[]).map((plan) => (
            <li key={plan} className="flex flex-col gap-4 rounded-xl border bg-card p-6 shadow-sm">
              <div className="flex flex-col gap-1">
                <h2 className="text-lg font-semibold">{t(`plans.${plan}.name`)}</h2>
                <p className="text-sm text-muted-foreground">{t(`plans.${plan}.description`)}</p>
              </div>
              <p className="font-semibold text-primary-deep">{t('quote')}</p>
              <ul className="flex flex-1 flex-col gap-2 text-sm">
                {PLANS[plan].map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    {t(`features.${feature}`)}
                  </li>
                ))}
              </ul>
              <Button asChild variant="outline" className="h-11">
                <Link href={marketingPath('contact', locale)}>{t('requestQuote')}</Link>
              </Button>
            </li>
          ))}
        </ul>

        <section className="flex flex-col gap-4">
          <h2 className="text-xl font-semibold">{t('includedTitle')}</h2>
          <ul className="grid gap-3 sm:grid-cols-3">
            {INCLUDED.map((item) => (
              <li key={item} className="flex gap-2 text-sm">
                <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                {t(`included.${item}`)}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </MarketingPage>
  );
}
