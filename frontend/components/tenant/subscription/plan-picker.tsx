'use client';

import {
  ANNUAL_DISCOUNT_PERCENT,
  BILLING_INTERVALS,
  planIncludesApi,
  type BillingInterval,
  type OfferedPlanId,
  type PlansResponse,
  type Subscription,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, FormStatus } from '@/components/auth/form-parts';
import { SubscribeDialog } from '@/components/tenant/subscription/subscribe-dialog';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSubmit } from '@/lib/use-submit';
import { cn } from '@/lib/utils';

/**
 * The published plans, to choose from. An Organization BillingSoft charges by card subscribes to the
 * one it picks (a dialog says what it costs and when, and asks it to accept the terms); one billed
 * by hand changes it at once (`PATCH /api/subscription`). Either way the API refuses a plan the
 * Organization's users do not fit, saying so. Prices are the published ones (`catalog`), the same the
 * pricing page shows.
 */
export function PlanPicker({
  subscription,
  catalog,
}: {
  subscription: Subscription;
  catalog: PlansResponse;
}) {
  const t = useTranslations('subscription.page');
  const tFeatures = useTranslations('marketing.pricing.features');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const queryClient = useQueryClient();
  const [billingInterval, setBillingInterval] = useState<BillingInterval>(
    subscription.billingInterval,
  );
  const [applied, setApplied] = useState(false);
  const [subscribing, setSubscribing] = useState<OfferedPlanId | null>(null);
  const change = useSubmit(async (plan: OfferedPlanId) => {
    setApplied(false);
    queryClient.setQueryData(
      SUBSCRIPTION_QUERY_KEY,
      await api.changeSubscription({ plan, billingInterval }),
    );
    setApplied(true);
  });

  // Nothing paid yet: every plan, its own included, is subscribed to.
  const prepaidWithoutTerm = subscription.prepaid && !subscription.term;

  return (
    <div className="flex flex-col gap-6" id="planes">
      <div
        role="radiogroup"
        aria-label={t('interval')}
        className="flex w-fit flex-wrap items-center gap-1 rounded-full border bg-card p-1"
      >
        {BILLING_INTERVALS.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={billingInterval === value}
            onClick={() => setBillingInterval(value)}
            className={cn(
              'flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              billingInterval === value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent',
            )}
          >
            {tIntervals(value)}
            {value === 'annual' && (
              <span className="text-xs opacity-80">
                {t('save', { percent: ANNUAL_DISCOUNT_PERCENT })}
              </span>
            )}
          </button>
        ))}
      </div>

      <ul className="grid gap-4 lg:grid-cols-3">
        {catalog.plans.map(({ id: plan, users, transactions, price, overageUnitPrice }) => {
          const annual = billingInterval === 'annual';
          const isCurrent = plan === subscription.plan;
          const sameInterval = billingInterval === subscription.billingInterval;
          return (
            <li
              key={plan}
              className={cn(
                'flex flex-col gap-4 rounded-xl border bg-card p-5',
                isCurrent && 'border-primary',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">{tNames(plan)}</h3>
                {isCurrent && <Badge variant="success">{t('current')}</Badge>}
              </div>
              <div className="flex flex-col gap-1">
                <p className="flex items-baseline gap-1">
                  <span className="text-3xl font-semibold tracking-tight">
                    {formatPesos(annual ? price.annual / 12 : price.monthly)}
                  </span>
                  <span className="text-muted-foreground">{t('perMonth')}</span>
                </p>
                <p className="text-sm text-muted-foreground">
                  {annual
                    ? t('billedAnnually', { amount: formatPesos(price.annual) })
                    : t('billedMonthly')}
                </p>
              </div>
              <ul className="flex flex-col gap-1 text-sm">
                <li>{tFeatures('users', { count: users })}</li>
                <li>{tFeatures('transactions', { count: transactions })}</li>
                {planIncludesApi(plan) && <li>{tFeatures('api')}</li>}
                <li className="text-muted-foreground">
                  {t('extraPrice', { amount: formatPesos(overageUnitPrice) })}
                </li>
              </ul>
              <Button
                className="mt-auto h-11"
                variant={isCurrent && !prepaidWithoutTerm ? 'outline' : 'default'}
                disabled={change.pending || (isCurrent && sameInterval && !prepaidWithoutTerm)}
                onClick={() =>
                  subscription.prepaid ? setSubscribing(plan) : void change.submit(plan)
                }
              >
                {change.pending && <Loader2 className="animate-spin" aria-hidden />}
                {subscription.prepaid
                  ? prepaidWithoutTerm
                    ? t('subscribe', { plan: tNames(plan) })
                    : isCurrent && sameInterval
                      ? t('yourPlan')
                      : isCurrent
                        ? t('switchInterval', {
                            interval: tIntervals(billingInterval).toLowerCase(),
                          })
                        : t('changeTo', { plan: tNames(plan) })
                  : isCurrent
                    ? sameInterval
                      ? t('yourPlan')
                      : t('switchInterval', { interval: tIntervals(billingInterval).toLowerCase() })
                    : t('choose', { plan: tNames(plan) })}
              </Button>
            </li>
          );
        })}
      </ul>

      {subscribing && (
        <SubscribeDialog
          subscription={subscription}
          plan={subscribing}
          billingInterval={billingInterval}
          onClose={() => setSubscribing(null)}
        />
      )}
      {applied && <FormStatus>{t('applied')}</FormStatus>}
      <FormError error={change.error} />
    </div>
  );
}
