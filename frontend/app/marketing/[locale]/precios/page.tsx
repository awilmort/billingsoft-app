import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { CtaBand } from '@/components/marketing/cta-band';
import { Faq } from '@/components/marketing/faq';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { PartnerPlan } from '@/components/marketing/partner-plan';
import { PricingPlans } from '@/components/marketing/pricing-plans';
import { CheckList, CONTAINER, Section } from '@/components/marketing/section';
import { resolveLocale } from '@/lib/i18n';
import { fetchPlanCatalog } from '@/lib/plan-catalog';
import { metadataFor } from '@/lib/marketing-metadata';
import { formatPesos } from '@/lib/money';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('pricing');

const INCLUDED = ['support', 'updates', 'security', 'onboarding'] as const;

const FAQ = ['price', 'integrate', 'partner', 'onboarding', 'start'] as const;

export default async function PricingPage({ params }: PageProps<'/marketing/[locale]/precios'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.pricing' });
  const tNames = await getTranslations({ locale, namespace: 'plans.names' });
  const messages = await getMessages({ locale });
  const catalog = await fetchPlanCatalog();

  return (
    <MarketingPage page="pricing" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')} />

      <div className={cn(CONTAINER, 'py-16 sm:py-20')}>
        {/* Only the strings the plan cards use travel to the browser. */}
        <NextIntlClientProvider
          locale={locale}
          messages={{ plans: messages.plans, marketing: { pricing: messages.marketing.pricing } }}
        >
          <PricingPlans locale={locale} catalog={catalog} />
        </NextIntlClientProvider>
      </div>

      <Section tone="card" title={t('extra.title')}>
        <div className="flex flex-col gap-8">
          <p className="max-w-3xl text-pretty text-muted-foreground">{t('extra.description')}</p>
          <div className="relative overflow-x-auto rounded-2xl border bg-background">
            <table className="w-full min-w-md text-left text-sm">
              <thead className="border-b">
                <tr>
                  <th scope="col" className="px-5 py-4 font-semibold">
                    {t('extra.plan')}
                  </th>
                  <th scope="col" className="px-5 py-4 font-semibold">
                    {t('extra.included')}
                  </th>
                  <th scope="col" className="px-5 py-4 font-semibold">
                    {t('extra.price')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {catalog.plans.map(({ id, transactions, overageUnitPrice }) => (
                  <tr key={id}>
                    <th scope="row" className="px-5 py-3.5 font-medium">
                      {tNames(id)}
                    </th>
                    <td className="px-5 py-3.5">
                      {t('features.transactions', { count: transactions })}
                    </td>
                    <td className="px-5 py-3.5 tabular-nums">{formatPesos(overageUnitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex max-w-3xl flex-col gap-2">
            <h3 className="text-lg font-semibold">{t('extra.definitionTitle')}</h3>
            <p className="text-pretty text-muted-foreground">{t('extra.definition')}</p>
          </div>
        </div>
      </Section>

      <Section title={t('includedTitle')}>
        <CheckList
          items={INCLUDED.map((item) => t(`included.${item}`))}
          className="grid gap-4 sm:grid-cols-2"
        />
      </Section>

      {/* Only the strings the Partner section uses travel to the browser. */}
      <NextIntlClientProvider
        locale={locale}
        messages={{ plans: messages.plans, marketing: { pricing: messages.marketing.pricing } }}
      >
        <PartnerPlan locale={locale} catalog={catalog} />
      </NextIntlClientProvider>

      <Faq items={FAQ} locale={locale} />

      <CtaBand page="pricing" locale={locale} />
    </MarketingPage>
  );
}
