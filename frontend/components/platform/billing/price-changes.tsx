'use client';

import {
  PRICE_CHANGE_MIN_NOTICE_DAYS,
  PRICED_PLAN_IDS,
  type BillingPlan,
  type PriceChange,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY, useRefreshBilling } from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useCalendarDate } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

/**
 * Changing prices for Organizations already subscribed. A card subscription's amount is fixed, so
 * each subscriber is told at least 30 days ahead and confirms the new price; on the day the price
 * list takes it and a subscription not confirmed stops renewing. One change is pending at a time:
 * its effect, who has confirmed, and the way to cancel it; a form to schedule the next.
 */
export function PriceChanges({ plans }: { plans: BillingPlan[] }) {
  const t = useTranslations('platform.billing.priceChanges');
  const refresh = useRefreshBilling();
  const changes = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'price-changes'],
    queryFn: platformApi.priceChanges,
  });
  const pending = changes.data?.changes.find((change) => change.status === 'scheduled');
  const history = changes.data?.changes.filter((change) => change.status !== 'scheduled') ?? [];

  return (
    <section
      aria-labelledby="price-changes"
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="price-changes" className="font-semibold">
          {t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('help', { days: PRICE_CHANGE_MIN_NOTICE_DAYS })}
        </p>
      </div>
      {changes.isError && <FormError error={changes.error} />}
      {changes.isPending && (
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      )}
      {pending ? (
        <Pending change={pending} onChanged={refresh} />
      ) : (
        changes.data && <ScheduleForm plans={plans} onScheduled={refresh} />
      )}
      {history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t('history')}</summary>
          <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">
            {history.map((change) => (
              <li key={change.id}>
                {change.effectiveOn} · {t(`status.${change.status}`)} ·{' '}
                {PRICED_PLAN_IDS.map((plan) => formatPesos(change.prices[plan])).join(' / ')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Pending({ change, onChanged }: { change: PriceChange; onChanged: () => Promise<void> }) {
  const t = useTranslations('platform.billing.priceChanges');
  const tPlans = useTranslations('plans.names');
  const tCommon = useTranslations('platform.billing.common');
  const date = useCalendarDate();
  const cancel = useSubmit(async () => {
    await platformApi.cancelPriceChange(change.id);
    await onChanged();
  });
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{t('scheduledFor', { date: date(change.effectiveOn) })}</p>
        <Badge>{t('progress', { authorized: change.authorized, affected: change.affected })}</Badge>
      </div>
      <ul className="grid gap-1 sm:grid-cols-2">
        {PRICED_PLAN_IDS.map((plan) => (
          <li key={plan} className="flex justify-between gap-4">
            <span>{tPlans(plan)}</span>
            <span className="tabular-nums">{formatPesos(change.prices[plan])}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">{t('whatHappens')}</p>
      <FormError error={cancel.error} />
      <div>
        <Button variant="outline" onClick={() => void cancel.submit()} disabled={cancel.pending}>
          {cancel.pending && <Loader2 className="animate-spin" aria-hidden />}
          {tCommon('cancel')}
        </Button>
      </div>
    </div>
  );
}

function ScheduleForm({
  plans,
  onScheduled,
}: {
  plans: BillingPlan[];
  onScheduled: () => Promise<void>;
}) {
  const t = useTranslations('platform.billing.priceChanges');
  const tPlans = useTranslations('plans.names');
  const [effectiveOn, setEffectiveOn] = useState('');
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(plans.map((plan) => [plan.plan, String(plan.monthlyPrice)])),
  );
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    await platformApi.createPriceChange({
      effectiveOn,
      prices: {
        essential: Number(prices.essential),
        pro: Number(prices.pro),
        max: Number(prices.max),
        business: Number(prices.business),
        scale: Number(prices.scale),
        partner: Number(prices.partner),
      },
    });
    await onScheduled();
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {PRICED_PLAN_IDS.map((plan) => (
          <FormField
            key={plan}
            label={tPlans(plan)}
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={prices[plan] ?? ''}
            onChange={(event) => setPrices({ ...prices, [plan]: event.target.value })}
            error={fieldErrors.prices}
          />
        ))}
      </div>
      <FormField
        label={t('effectiveOn')}
        hint={t('effectiveOnHelp', { days: PRICE_CHANGE_MIN_NOTICE_DAYS })}
        type="date"
        value={effectiveOn}
        onChange={(event) => setEffectiveOn(event.target.value)}
        error={fieldErrors.effectiveOn}
      />
      <FormError error={error} />
      <div>
        <Button type="submit" disabled={pending || !effectiveOn}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('schedule')}
        </Button>
      </div>
    </form>
  );
}
