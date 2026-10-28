import { BarChart3, Building2, Check, Minus, MonitorSmartphone } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CtaBand } from '@/components/marketing/cta-band';
import { Faq } from '@/components/marketing/faq';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { CheckList, CONTAINER, IconTile, Section } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('pricing');

/**
 * No prices are published yet: each plan is quoted by volume. Each plan includes everything in the
 * one before it, plus what it adds — the plan cards and the comparison table both read this.
 */
const PLANS = ['app', 'api', 'firms'] as const;
type Plan = (typeof PLANS)[number];
const PLAN_ADDS = {
  app: ['issue', 'users', 'printing', 'receiving', 'storage'],
  api: ['api', 'webhooks', 'keys'],
  firms: ['organizations', 'onboarding'],
} as const satisfies Record<Plan, readonly string[]>;
const EVERYTHING_IN: Record<Plan, 'everythingInApp' | 'everythingInApi' | undefined> = {
  app: undefined,
  api: 'everythingInApp',
  firms: 'everythingInApi',
};

/** Every feature, with the first plan that includes it. */
const FEATURE_ROWS = PLANS.flatMap((plan, planIndex) =>
  PLAN_ADDS[plan].map((feature) => ({ feature, fromPlan: planIndex })),
);

const FACTORS = [
  { key: 'volume', icon: BarChart3 },
  { key: 'channel', icon: MonitorSmartphone },
  { key: 'organizations', icon: Building2 },
] as const;

const INCLUDED = ['support', 'updates', 'security', 'onboarding'] as const;

const FAQ = ['price', 'integrate', 'onboarding', 'start'] as const;

export default async function PricingPage({ params }: PageProps<'/marketing/[locale]/precios'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.pricing' });

  return (
    <MarketingPage page="pricing" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')} />

      <div className={cn(CONTAINER, 'py-16 sm:py-20')}>
        <ul className="grid gap-6 md:grid-cols-3">
          {PLANS.map((plan) => {
            const inherited = EVERYTHING_IN[plan];
            const features = inherited ? [inherited, ...PLAN_ADDS[plan]] : [...PLAN_ADDS[plan]];
            return (
              <li
                key={plan}
                className="flex flex-col gap-6 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
              >
                <div className="flex flex-col gap-2">
                  <h2 className="text-2xl font-semibold">{t(`plans.${plan}.name`)}</h2>
                  <p className="text-pretty text-muted-foreground">
                    {t(`plans.${plan}.description`)}
                  </p>
                </div>
                <p className="text-lg font-semibold text-primary-deep">{t('quote')}</p>
                <Button asChild size="lg" className="h-11">
                  <Link href={marketingPath('contact', locale)}>{t('requestQuote')}</Link>
                </Button>
                <CheckList
                  items={features.map((feature) => t(`features.${feature}`))}
                  className="border-t pt-6 text-sm"
                />
              </li>
            );
          })}
        </ul>
      </div>

      <Section tone="card" title={t('factors.title')}>
        <ul className="grid gap-8 sm:grid-cols-3">
          {FACTORS.map(({ key, icon }) => (
            <li key={key} className="flex flex-col gap-3">
              <IconTile icon={icon} />
              <h3 className="text-lg font-semibold">{t(`factors.items.${key}.title`)}</h3>
              <p className="text-muted-foreground">{t(`factors.items.${key}.description`)}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={t('compare.title')}>
        {/* Relative: the cells' screen-reader labels are positioned, and must scroll with the table. */}
        <div className="relative overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-xl text-left text-sm">
            <thead className="border-b bg-background">
              <tr>
                <th scope="col" className="px-5 py-4 font-semibold">
                  {t('compare.feature')}
                </th>
                {PLANS.map((plan) => (
                  <th key={plan} scope="col" className="px-5 py-4 text-center font-semibold">
                    {t(`plans.${plan}.name`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {FEATURE_ROWS.map(({ feature, fromPlan }) => (
                <tr key={feature}>
                  <th scope="row" className="px-5 py-3.5 font-normal">
                    {t(`features.${feature}`)}
                  </th>
                  {PLANS.map((plan, planIndex) => (
                    <td key={plan} className="px-5 py-3.5 text-center">
                      {planIndex >= fromPlan ? (
                        <Check className="mx-auto size-5 text-primary" aria-hidden />
                      ) : (
                        <Minus className="mx-auto size-5 text-muted-foreground/60" aria-hidden />
                      )}
                      <span className="sr-only">
                        {planIndex >= fromPlan ? t('compare.included') : t('compare.notIncluded')}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section tone="card" title={t('includedTitle')}>
        <CheckList
          items={INCLUDED.map((item) => t(`included.${item}`))}
          className="grid gap-4 sm:grid-cols-2"
        />
      </Section>

      <Faq items={FAQ} locale={locale} />

      <CtaBand page="pricing" locale={locale} />
    </MarketingPage>
  );
}
