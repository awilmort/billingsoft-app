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
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SubscribeDialog } from '@/components/tenant/subscription/subscribe-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatPesos } from '@/lib/money';
import { paymentIsDue } from '@/lib/subscription';
import { cn } from '@/lib/utils';

/**
 * The published plans, to choose from. Choosing one opens a dialog that says what it costs and when,
 * how it is paid (by card, or by bank transfer), and asks the Organization to accept the terms; the
 * plan starts today, charged in full. The API refuses a plan the Organization's users do not fit,
 * saying so. Prices are the published ones (`catalog`), the same the pricing page shows.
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
  const [billingInterval, setBillingInterval] = useState<BillingInterval>(
    subscription.billingInterval,
  );
  const [subscribing, setSubscribing] = useState<OfferedPlanId | null>(null);

  // Payment is due on the plan it has selected: it pays that one, or picks another.
  const paymentDue = paymentIsDue(subscription);
  // Nothing paid for it now (never paid, lapsed or cancelled): every plan, its own included, is
  // subscribed to.
  const unpaid =
    subscription.prepaid &&
    (!subscription.term || paymentDue || subscription.lockedReason === 'canceled');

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
                variant={isCurrent && !unpaid ? 'outline' : 'default'}
                disabled={isCurrent && sameInterval && !unpaid}
                onClick={() => setSubscribing(plan)}
              >
                {isCurrent && paymentDue
                  ? t('payPlan', { plan: tNames(plan) })
                  : unpaid
                    ? t('subscribe', { plan: tNames(plan) })
                    : isCurrent && sameInterval
                      ? t('yourPlan')
                      : isCurrent
                        ? t('switchInterval', {
                            interval: tIntervals(billingInterval).toLowerCase(),
                          })
                        : t('changeTo', { plan: tNames(plan) })}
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
    </div>
  );
}
