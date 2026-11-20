'use client';

import type { BillingInterval, OfferedPlanId, Subscription } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { QuoteLines } from '@/components/tenant/subscription/quote-lines';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { useCalendarDate } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

/**
 * What subscribing to a plan comes to, said before anything is charged: the price, the card
 * processor's fee, ITBIS, when the card is charged and the day it renews — and the box to accept
 * the terms. Subscribing again to the plan it already paid for (to confirm a new price, or to
 * resume a renewal that was stopped) charges nothing until the term it paid ends; changing plan
 * charges the full price of the new one now and starts its cycle today, which the dialog says
 * plainly. The card is entered on the payment processor's own page.
 */
export function SubscribeDialog({
  subscription,
  plan,
  billingInterval,
  priceChange = false,
  onClose,
}: {
  subscription: Subscription;
  plan: OfferedPlanId;
  billingInterval: BillingInterval;
  /** Confirming the price a price change announced. */
  priceChange?: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('subscription.subscribe');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const date = useCalendarDate();
  const [accepted, setAccepted] = useState(false);

  const quote = useQuery({
    queryKey: ['subscription', 'quote', plan, billingInterval, priceChange],
    queryFn: () => api.checkoutQuote({ plan, billingInterval, priceChange }),
  });
  const go = useSubmit(async () => {
    goTo(
      (
        await api.startCardCheckout({
          plan,
          billingInterval,
          acceptTerms: true,
          ...(priceChange && { priceChange: true }),
        })
      ).url,
    );
  });

  const changesPlan =
    !!subscription.term &&
    (plan !== subscription.plan || billingInterval !== subscription.billingInterval);
  const data = quote.data;
  const chargedLater = !!data && !data.chargedNow;
  const everyInterval = tIntervals(billingInterval).toLowerCase();

  return (
    <Dialog open onOpenChange={(open) => !open && !go.pending && onClose()}>
      <DialogContent
        title={priceChange ? t('titlePriceChange') : t('title', { plan: tNames(plan) })}
        description={t('description', { interval: everyInterval })}
        closeLabel={t('close')}
        className="max-h-[90vh] max-w-lg overflow-y-auto"
      >
        {!data ? (
          <QueryStatus isPending={quote.isPending} error={quote.error} />
        ) : (
          <>
            <QuoteLines quote={data.quote} />
            <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
              {chargedLater ? (
                <>
                  <li>{t('notToday', { date: date(data.firstChargeOn) })}</li>
                  <li>
                    {t('renews', {
                      day: data.renewalDay,
                      interval: billingInterval,
                      amount: formatPesos(data.quote.total),
                    })}
                  </li>
                </>
              ) : (
                <>
                  <li>{t('chargedToday', { amount: formatPesos(data.quote.total) })}</li>
                  <li>
                    {t('renews', {
                      day: data.renewalDay,
                      interval: billingInterval,
                      amount: formatPesos(data.quote.total),
                    })}
                  </li>
                </>
              )}
              {changesPlan && <li className="text-foreground">{t('changeNote')}</li>}
              <li>{t('cancelAnytime')}</li>
              <li>{t('cardPage')}</li>
            </ul>
            <TermsCheckbox checked={accepted} onChange={setAccepted} disabled={go.pending} />
            <FormError error={go.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={onClose} disabled={go.pending}>
                {t('cancel')}
              </Button>
              <Button disabled={!accepted || go.pending} onClick={() => void go.submit()}>
                {go.pending && <Loader2 className="animate-spin" aria-hidden />}
                {chargedLater ? t('confirm') : t('pay', { amount: formatPesos(data.quote.total) })}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
