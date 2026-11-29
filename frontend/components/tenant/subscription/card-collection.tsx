'use client';

import type { PaymentMethodResponse, Subscription } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, Loader2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { PAYMENT_METHOD_QUERY_KEY } from '@/components/tenant/subscription/query-keys';
import { SubscribeDialog } from '@/components/tenant/subscription/subscribe-dialog';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { useConfirmationWindow } from '@/lib/use-confirmation-window';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

const POLL_MS = 2_000;

/**
 * The card that pays the subscription by itself (`/api/subscription/payment-method`): when it
 * renews and for how much, updating it and stopping the renewal. Subscribing happens from the plan
 * chosen above; entering and updating a card happens on the payment processor's own pages, so
 * BillingSoft never sees it. When the Organization comes back from entering one, the page waits for
 * the processor's confirmation (a webhook, which can lag) instead of showing a state that is about
 * to change.
 */
export function CardCollection({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.card');
  const params = useSearchParams();
  const returned = params.get('tarjeta');
  const confirming = useConfirmationWindow();
  const query = useQuery({
    queryKey: PAYMENT_METHOD_QUERY_KEY,
    queryFn: api.paymentMethod,
    refetchInterval: (state) =>
      returned === 'ok' && confirming && state.state.data?.mandate?.status !== 'active'
        ? POLL_MS
        : false,
  });

  if (!query.data) {
    return query.isError ? (
      <Card>
        <CardContent>
          <QueryStatus isPending={false} error={query.error} />
        </CardContent>
      </Card>
    ) : null;
  }
  const { enabled, ineligible, mandate } = query.data;
  // Where the integration is off, or the Organization is not one BillingSoft charges by card (a
  // partner's customer, a custom or partner plan, one billed by hand), cards are not its business.
  if (!enabled || ineligible) return null;

  const waiting = returned === 'ok' && confirming && mandate?.status !== 'active';

  return (
    <Card id="tarjeta">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <CreditCard className="size-5" aria-hidden />
          {t('title')}
        </CardTitle>
        {mandate && !waiting && <StatusBadge mandate={mandate} />}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {waiting ? (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t('confirming')}
          </p>
        ) : (
          <>
            {returned === 'cancelado' && !mandate && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('cancelledReturn')}
              </p>
            )}
            {returned === 'ok' && mandate?.status !== 'active' && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('stillProcessing')}
              </p>
            )}
            <Body data={query.data} subscription={subscription} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function StatusBadge({ mandate }: { mandate: NonNullable<PaymentMethodResponse['mandate']> }) {
  const t = useTranslations('subscription.card.status');
  const variant =
    mandate.status === 'active'
      ? 'success'
      : mandate.status === 'past_due'
        ? 'destructive'
        : 'neutral';
  return <Badge variant={variant}>{t(mandate.status)}</Badge>;
}

function Body({ data, subscription }: { data: PaymentMethodResponse; subscription: Subscription }) {
  const t = useTranslations('subscription.card');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const [resuming, setResuming] = useState(false);
  const { mandate } = data;

  const portal = useSubmit(async () => goTo((await api.cardPortal()).url));
  const cancel = useSubmit(async () => {
    await api.stopAutoCharge();
    setCancelling(false);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: PAYMENT_METHOD_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY }),
    ]);
  });

  const live = mandate && (mandate.status === 'active' || mandate.status === 'past_due');
  if (!live) {
    // Nothing charges it by itself. What it paid for keeps working until the term ends, and its
    // renewal is asked for with a payment link; it can put a card on again, which charges it then.
    if (
      subscription.term &&
      !subscription.term.canceledAt &&
      subscription.plan !== 'partner' &&
      subscription.plan !== 'custom'
    ) {
      return (
        <>
          <p className="text-sm text-muted-foreground">
            {t('notRenewing', { date: moment(subscription.term.end) })}
          </p>
          <div>
            <Button onClick={() => setResuming(true)}>{t('resume')}</Button>
          </div>
          {resuming && (
            <SubscribeDialog
              subscription={subscription}
              plan={subscription.plan}
              billingInterval={subscription.billingInterval}
              onClose={() => setResuming(false)}
            />
          )}
        </>
      );
    }
    return <p className="text-sm text-muted-foreground">{t('lead')}</p>;
  }

  return (
    <>
      {mandate.status === 'past_due' && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          {t('pastDue', { amount: formatPesos(mandate.amount) })}
          {mandate.pastDueSince && ` ${t('pastDueSince', { since: moment(mandate.pastDueSince) })}`}
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t('amount')}</dt>
        <dd className="tabular-nums">
          {formatPesos(mandate.amount)}{' '}
          <span className="text-muted-foreground">
            {t('every', { interval: mandate.billingInterval })}
          </span>
        </dd>
        {subscription.term && (
          <>
            <dt className="text-muted-foreground">{t('nextCharge')}</dt>
            <dd>{moment(subscription.term.end)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('since')}</dt>
        <dd>{moment(mandate.since)}</dd>
      </dl>
      <p className="text-sm text-muted-foreground">{t('how')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void portal.submit()} disabled={portal.pending}>
          {portal.pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('update')}
        </Button>
        <Button variant="ghost" onClick={() => setCancelling(true)}>
          {t('cancel')}
        </Button>
      </div>
      <FormError error={portal.error} />

      <Dialog
        open={cancelling}
        onOpenChange={(open) => !open && !cancel.pending && setCancelling(false)}
      >
        <DialogContent
          title={t('cancelTitle')}
          description={
            subscription.term
              ? t('cancelHelp', { date: moment(subscription.term.end) })
              : t('cancelHelpNoTerm')
          }
          closeLabel={t('close')}
        >
          <FormError error={cancel.error} />
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => setCancelling(false)}
              disabled={cancel.pending}
            >
              {t('keep')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void cancel.submit()}
              disabled={cancel.pending}
            >
              {cancel.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('cancelConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
