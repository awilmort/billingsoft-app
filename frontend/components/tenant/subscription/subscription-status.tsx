'use client';

import { TRIAL_MAX_DOCUMENTS, type Subscription } from '@billingsoft/shared';
import { Ban, CircleCheck, Hourglass, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SubscribeDialog } from '@/components/tenant/subscription/subscribe-dialog';
import { Button } from '@/components/ui/button';
import { formatPesos } from '@/lib/money';
import { planIsFree } from '@/lib/subscription';
import { useMoment } from '@/lib/use-moment';
import { cn } from '@/lib/utils';

/**
 * Where an Organization BillingSoft charges by card stands, said first and plainly on the
 * subscription page: on its trial (and until when), paid (and through when), being renewed, late (and
 * until when it can still issue), or locked (and what to do). A price change it has to confirm follows.
 */
export function SubscriptionStatus({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.status');
  const moment = useMoment();
  const { term, trialEndsAt, graceEndsAt, lockedReason } = subscription;
  const status = subscription.renewing ? 'renewing' : subscription.status;

  const tone =
    status === 'locked'
      ? 'border-destructive/40 bg-destructive/5'
      : status === 'grace'
        ? 'border-warning/40 bg-warning/5'
        : 'bg-card';
  const Icon =
    status === 'locked'
      ? Ban
      : status === 'grace'
        ? TriangleAlert
        : status === 'trial' || status === 'renewing'
          ? Hourglass
          : CircleCheck;

  return (
    <div className="flex flex-col gap-4">
      <section
        role={status === 'locked' || status === 'grace' ? 'alert' : 'status'}
        className={cn('flex gap-3 rounded-xl border p-4 text-sm', tone)}
      >
        <Icon
          className={cn(
            'mt-0.5 size-5 shrink-0',
            status === 'locked' && 'text-destructive',
            status === 'grace' && 'text-warning',
            status === 'active' && 'text-success',
          )}
          aria-hidden
        />
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">
            {status === 'locked'
              ? t(`locked.${lockedReason ?? 'payment_required'}.title`)
              : t(`${status === 'grace' && !term ? 'discountEnded' : status}.title`)}
          </h2>
          <p className="text-muted-foreground">
            {status === 'trial' &&
              t('trial.body', { date: moment(trialEndsAt!), limit: TRIAL_MAX_DOCUMENTS })}
            {status === 'active' &&
              (planIsFree(subscription)
                ? t('active.free')
                : term &&
                  t('active.body', { date: moment(term.end), interval: term.periodMonths }))}
            {status === 'renewing' && t('renewing.body')}
            {status === 'grace' &&
              t(term ? 'grace.body' : 'discountEnded.body', { date: moment(graceEndsAt!) })}
            {status === 'locked' && t(`locked.${lockedReason ?? 'payment_required'}.body`)}
          </p>
        </div>
      </section>
      <PriceChangeBanner subscription={subscription} />
    </div>
  );
}

/** A price change the Organization has to confirm (or has), with the old and the new price. */
function PriceChangeBanner({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.priceChange');
  const [confirming, setConfirming] = useState(false);
  const change = subscription.priceChange;
  if (!change || subscription.plan === 'custom') return null;
  const date = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString('es-DO', {
      dateStyle: 'long',
      timeZone: 'UTC',
    });

  if (change.authorized) {
    return (
      <p role="status" className="rounded-xl border bg-muted/40 p-4 text-sm">
        {t('authorized', { date: date(change.effectiveOn), amount: formatPesos(change.newTotal) })}
      </p>
    );
  }
  return (
    <section
      role="status"
      className="flex flex-col gap-3 rounded-xl border border-primary/40 bg-primary/5 p-4 text-sm"
    >
      <h2 className="text-base font-semibold">{t('title')}</h2>
      <p>
        {t('body', {
          date: date(change.effectiveOn),
          from: formatPesos(change.currentTotal),
          to: formatPesos(change.newTotal),
        })}
      </p>
      <p className="text-muted-foreground">
        {t('consequence', { date: date(change.effectiveOn) })}
      </p>
      <div>
        <Button onClick={() => setConfirming(true)}>{t('confirm')}</Button>
      </div>
      {confirming && subscription.plan !== 'partner' && (
        <SubscribeDialog
          subscription={subscription}
          plan={subscription.plan}
          billingInterval={subscription.billingInterval}
          priceChange
          onClose={() => setConfirming(false)}
        />
      )}
    </section>
  );
}
