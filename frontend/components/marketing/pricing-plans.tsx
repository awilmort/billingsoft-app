'use client';

import {
  ANNUAL_DISCOUNT_PERCENT,
  planIncludesApi,
  TRIAL_DAYS,
  type BillingInterval,
  type Locale,
  type OfferedPlanId,
  type PlansResponse,
} from '@billingsoft/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CheckList } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { formatPesos } from '@/lib/money';
import { marketingPath } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

const SHARED_FEATURES = ['issue', 'printing', 'receiving', 'storage'] as const;

/** Where a plan's call to action goes: the trial form with the plan and interval preselected. */
export function trialHref(plan: OfferedPlanId, interval: BillingInterval, locale: Locale): string {
  return `${marketingPath('trial', locale)}?plan=${plan}&interval=${interval}`;
}

/**
 * The plans with their prices, monthly or annual (a year up front, less `ANNUAL_DISCOUNT_PERCENT`).
 * Prices and limits come from the published catalog (`GET /api/public/plans`), the one an operator
 * edits and the API serves partners. The annual price is shown per month too, so the two can be
 * compared at a glance.
 */
export function PricingPlans({ locale, catalog }: { locale: Locale; catalog: PlansResponse }) {
  const t = useTranslations('marketing.pricing');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const [interval, setInterval] = useState<BillingInterval>('monthly');

  return (
    <div className="flex flex-col gap-10">
      <div
        role="radiogroup"
        aria-label={t('interval.label')}
        className="flex w-fit flex-wrap items-center gap-1 self-center rounded-full border bg-card p-1"
      >
        {(['monthly', 'annual'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={interval === value}
            onClick={() => setInterval(value)}
            className={cn(
              'flex h-11 items-center gap-2 rounded-full px-5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              interval === value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent',
            )}
          >
            {tIntervals(value)}
            {value === 'annual' && (
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-xs',
                  interval === 'annual' ? 'bg-white/20' : 'bg-highlight/40 text-foreground',
                )}
              >
                {t('interval.save', { percent: ANNUAL_DISCOUNT_PERCENT })}
              </span>
            )}
          </button>
        ))}
      </div>

      <ul className="grid gap-6 lg:grid-cols-3">
        {catalog.plans.map(({ id: plan, users, transactions, price }) => {
          const annual = interval === 'annual';
          const perMonth = annual ? price.annual / 12 : price.monthly;
          return (
            <li
              key={plan}
              className="flex flex-col gap-6 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
            >
              <div className="flex flex-col gap-2">
                <h2 className="text-2xl font-semibold">{tNames(plan)}</h2>
                <p className="text-pretty text-muted-foreground">
                  {t(`plans.${plan}.description`)}
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <p className="flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight">
                    {formatPesos(perMonth)}
                  </span>
                  <span className="text-muted-foreground">{t('perMonth')}</span>
                </p>
                <p className="min-h-10 text-sm text-muted-foreground">
                  {annual
                    ? t('billedAnnually', { amount: formatPesos(price.annual) })
                    : t('billedMonthly')}
                  {annual && (
                    <>
                      <br />
                      <span className="font-medium text-primary-deep">
                        {t('annualSavings', {
                          amount: formatPesos(price.monthly * 12 - price.annual),
                        })}
                      </span>
                    </>
                  )}
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Button asChild size="lg" className="h-11">
                  <Link href={trialHref(plan, interval, locale)}>
                    {t('startTrial', { days: TRIAL_DAYS })}
                  </Link>
                </Button>
                <p className="text-center text-xs text-muted-foreground">{t('noCard')}</p>
              </div>
              <CheckList
                items={[
                  t('features.users', { count: users }),
                  t('features.transactions', { count: transactions }),
                  ...SHARED_FEATURES.map((feature) => t(`features.${feature}`)),
                  ...(planIncludesApi(plan) ? [t('features.api')] : []),
                ]}
                className="border-t pt-6 text-sm"
              />
            </li>
          );
        })}
      </ul>
      <p className="text-center text-sm text-muted-foreground">{t('paymentNote')}</p>

      <div className="flex flex-col gap-4 rounded-2xl border bg-card p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('custom.title')}</h2>
          <p className="max-w-2xl text-pretty text-muted-foreground">
            {t('custom.description', {
              max: catalog.plans.at(-1)!.transactions,
              min: catalog.customPlan.minTransactions,
              step: catalog.customPlan.stepTransactions,
              stepPrice: formatPesos(catalog.customPlan.stepPrice),
            })}
          </p>
        </div>
        <Button asChild variant="outline" size="lg" className="h-11 shrink-0">
          <Link href={marketingPath('contact', locale)}>{t('custom.cta')}</Link>
        </Button>
      </div>
    </div>
  );
}
