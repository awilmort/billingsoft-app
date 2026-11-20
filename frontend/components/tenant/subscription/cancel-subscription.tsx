'use client';

import type { Subscription } from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { PAYMENT_METHOD_QUERY_KEY } from '@/components/tenant/subscription/card-collection';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

/**
 * How an Organization ends its subscription, whatever pays for it: the card it subscribed with
 * (it keeps what it paid for to the day its term ends, is never charged again, and can take it back
 * until then), a plan BillingSoft bills by hand (it asks, and a person ends it), a trial (nothing
 * is charged, so nothing to cancel) or a plan its partner manages (the partner's to cancel). The
 * date and what happens are said before it confirms, and again once it has.
 */
export function CancelSubscription({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.cancel');
  const moment = useMoment();
  const { term, trialEndsAt, status } = subscription;

  let body: React.ReactNode = null;
  // A partner's customer never gets here (it only certifies; its partner cancels it), and the
  // API refuses it too.
  if (subscription.billedBy === 'partner') {
    return null;
  } else if (!subscription.prepaid) {
    body = <RequestCancellation subscription={subscription} />;
  } else if (term && term.canceledAt) {
    body = <Canceled subscription={subscription} />;
  } else if (term && new Date(term.end) > new Date()) {
    body = <Cancel subscription={subscription} />;
  } else if (status === 'trial' && trialEndsAt) {
    body = (
      <p className="text-sm text-muted-foreground">{t('trial', { date: moment(trialEndsAt) })}</p>
    );
  }
  if (!body) return null;

  return (
    <Card id="cancelar">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{body}</CardContent>
    </Card>
  );
}

/** What the page has to ask for again after the subscription changes. */
function useRefresh() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: PAYMENT_METHOD_QUERY_KEY }),
    ]);
}

function Cancel({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.cancel');
  const moment = useMoment();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const cancel = useSubmit(async () => {
    await api.cancelSubscription();
    setOpen(false);
    await refresh();
  });
  // The last day it can issue is the day before the term it paid ends.
  const lastDay = moment(
    new Date(new Date(subscription.term!.end).getTime() - 86_400_000).toISOString(),
  );

  return (
    <>
      <p className="text-sm text-muted-foreground">{t('lead')}</p>
      <div>
        <Button variant="outline" onClick={() => setOpen(true)}>
          {t('button')}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(next) => !next && !cancel.pending && setOpen(false)}>
        <DialogContent
          title={t('dialogTitle')}
          description={t('dialogHelp', { date: lastDay })}
          closeLabel={t('close')}
        >
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>{t('points.noMoreCharges')}</li>
            <li>{t('points.noRefund')}</li>
            <li>{t('points.keepsData')}</li>
            <li>{t('points.canResume')}</li>
          </ul>
          <FormError error={cancel.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={cancel.pending}>
              {t('keep')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void cancel.submit()}
              disabled={cancel.pending}
            >
              {cancel.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('confirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Canceled({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.cancel');
  const moment = useMoment();
  const refresh = useRefresh();
  const ends = new Date(subscription.term!.end);
  const resume = useSubmit(async () => {
    await api.resumeSubscription();
    await refresh();
  });
  const lastDay = moment(new Date(ends.getTime() - 86_400_000).toISOString());

  return (
    <>
      <div role="status" className="flex flex-col gap-1 text-sm">
        <p className="font-medium">{t('canceledTitle')}</p>
        <p className="text-muted-foreground">{t('canceledBody', { date: lastDay })}</p>
      </div>
      {ends > new Date() && (
        <div>
          <Button onClick={() => void resume.submit()} disabled={resume.pending}>
            {resume.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('resume')}
          </Button>
        </div>
      )}
      <FormError error={resume.error} />
    </>
  );
}

function RequestCancellation({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.cancel.request');
  const common = useTranslations('subscription.cancel');
  const moment = useMoment();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const request = useSubmit(async () => {
    await api.requestCancellation();
    setOpen(false);
    await refresh();
  });
  const withdraw = useSubmit(async () => {
    await api.withdrawCancellation();
    await refresh();
  });
  const requestedAt = subscription.cancellationRequestedAt;

  if (requestedAt) {
    return (
      <>
        <p role="status" className="text-sm text-muted-foreground">
          {t('requested', { date: moment(requestedAt) })}
        </p>
        <div>
          <Button
            variant="outline"
            onClick={() => void withdraw.submit()}
            disabled={withdraw.pending}
          >
            {withdraw.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('withdraw')}
          </Button>
        </div>
        <FormError error={withdraw.error} />
      </>
    );
  }

  return (
    <>
      <p className="text-sm text-muted-foreground">{t('lead')}</p>
      <div>
        <Button variant="outline" onClick={() => setOpen(true)}>
          {t('button')}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(next) => !next && !request.pending && setOpen(false)}>
        <DialogContent
          title={t('dialogTitle')}
          description={t('dialogHelp')}
          closeLabel={common('close')}
        >
          <FormError error={request.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={request.pending}>
              {common('keep')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void request.submit()}
              disabled={request.pending}
            >
              {request.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('confirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
