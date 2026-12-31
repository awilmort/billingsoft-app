'use client';

import { usageShare, warningLevelOf } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePermission } from '@/components/tenant/tenant-session';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { api } from '@/lib/api';
import { SUBSCRIPTION_PATH } from '@/lib/tenant-routes';
import { useMoment } from '@/lib/use-moment';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

/** A trial this close to its end is worth interrupting for. */
const TRIAL_NOTICE_DAYS = 3;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Tells whoever manages the subscription, on every dashboard page but the subscription's own, what
 * needs them: BillingSoft is locked until they pay, the renewal could not be charged, the trial is
 * about to end, or their transactions are running out — the most urgent one, with the way to fix it.
 * Silent while loading and if the check fails: the subscription page itself says more.
 */
export function SubscriptionNotice() {
  const t = useTranslations('tenant.subscriptionNotice');
  const moment = useMoment();
  const now = useNow();
  const canManage = usePermission('billing.subscription.manage');
  const onSubscriptionPage = usePathname() === SUBSCRIPTION_PATH;
  const query = useQuery({
    queryKey: SUBSCRIPTION_QUERY_KEY,
    queryFn: api.subscription,
    enabled: canManage,
    retry: false,
  });

  if (!canManage || onSubscriptionPage || !query.data) return null;
  const subscription = query.data.subscription;
  if (!subscription.prepaid) return null;

  const { status, transactions } = subscription;
  const level =
    transactions.included === null
      ? 0
      : warningLevelOf(usageShare(transactions.used, transactions.included, transactions.packs));

  let message: string | null = null;
  let urgent = false;
  if (status === 'locked') {
    message = t(subscription.lockedReason === 'trial_ended' ? 'trialEnded' : 'locked');
    urgent = true;
  } else if (status === 'grace' && !subscription.renewing) {
    message = t(subscription.term ? 'grace' : 'discountEnded', {
      date: moment(subscription.graceEndsAt!),
    });
    urgent = true;
  } else if (level >= 100) {
    message =
      status === 'trial'
        ? t('trialExhausted', { limit: transactions.included ?? 0 })
        : t('exhausted');
    urgent = true;
  } else if (
    status === 'trial' &&
    subscription.trialEndsAt &&
    Math.ceil((Date.parse(subscription.trialEndsAt) - now) / DAY_MS) <= TRIAL_NOTICE_DAYS
  ) {
    message = t('trialEnding', { date: moment(subscription.trialEndsAt) });
  } else if (level >= 80) {
    message =
      status === 'trial'
        ? t('trialLimit', { limit: transactions.included ?? 0 })
        : t(level >= 90 ? 'warn90' : 'warn80');
  }
  if (!message) return null;

  return (
    <div
      role={urgent ? 'alert' : 'status'}
      className={cn(
        'mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border p-3 text-sm',
        urgent ? 'border-destructive/40 bg-destructive/5' : 'border-warning/40 bg-warning/5',
      )}
    >
      <TriangleAlert
        className={cn('size-4 shrink-0', urgent ? 'text-destructive' : 'text-warning')}
        aria-hidden
      />
      <p className="flex-1">{message}</p>
      <Link
        href={SUBSCRIPTION_PATH}
        className="font-medium text-primary-deep underline-offset-4 hover:underline"
      >
        {t(level >= 80 && status === 'active' ? 'buyAction' : 'action')}
      </Link>
    </div>
  );
}
