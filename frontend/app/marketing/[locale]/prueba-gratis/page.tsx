import { TRIAL_DAYS } from '@billingsoft/shared';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { CheckList, CONTAINER } from '@/components/marketing/section';
import { SignupForm } from '@/components/marketing/signup-form';
import { resolveLocale } from '@/lib/i18n';
import { fetchPlanCatalog } from '@/lib/plan-catalog';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('trial');

const INCLUDES = ['plan', 'dgii', 'end'] as const;

export default async function TrialPage({
  params,
}: PageProps<'/marketing/[locale]/prueba-gratis'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.trial' });
  const messages = await getMessages({ locale });
  const catalog = await fetchPlanCatalog();

  return (
    <MarketingPage page="trial" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title', { days: TRIAL_DAYS })} lead={t('lead')} />
      <div
        className={cn(CONTAINER, 'grid items-start gap-12 py-16 sm:py-20 lg:grid-cols-[1.4fr_1fr]')}
      >
        {/* Only the strings the form uses travel to the browser. */}
        <NextIntlClientProvider
          locale={locale}
          messages={{
            common: messages.common,
            plans: messages.plans,
            marketing: { trial: messages.marketing.trial, pricing: messages.marketing.pricing },
          }}
        >
          {/* The form reads `?plan=&interval=`, which a statically rendered page learns in the browser. */}
          <Suspense fallback={null}>
            <SignupForm
              catalog={catalog}
              termsHref={marketingPath('terms', locale)}
              privacyHref={marketingPath('privacy', locale)}
            />
          </Suspense>
        </NextIntlClientProvider>

        <aside className="flex flex-col gap-4 rounded-2xl border bg-card p-6">
          <h2 className="font-semibold">{t('stepsTitle')}</h2>
          <CheckList items={INCLUDES.map((item) => t(`steps.${item}`))} className="text-sm" />
        </aside>
      </div>
    </MarketingPage>
  );
}
