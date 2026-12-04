'use client';

import type { BillingInterval, OfferedPlanId, Subscription } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { QueryStatus } from '@/components/tenant/billing/loading';
import {
  PAYMENT_METHOD_QUERY_KEY,
  TRANSFER_INSTRUCTIONS_QUERY_KEY,
} from '@/components/tenant/subscription/query-keys';
import { QuoteLines } from '@/components/tenant/subscription/quote-lines';
import { TransferPayment } from '@/components/tenant/subscription/transfer-payment';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { paymentIsDue } from '@/lib/subscription';
import { useCalendarDate } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';
import { cn } from '@/lib/utils';

type Method = 'card' | 'transfer';

/**
 * What subscribing to a plan comes to, said before anything is charged, and how it is paid: by card
 * (the price, the card processor's fee, ITBIS, when the card is charged and the day it renews, the
 * card entered on the processor's own page) or by bank transfer (the price and ITBIS, where to send
 * the money and the receipt). Either is offered when it is on: the card when the payment processor
 * is, the transfer when the billing settings say where to pay. Subscribing again to the plan it
 * already paid for by card (to confirm a new price, or to resume a renewal that was stopped) charges
 * nothing until the term it paid ends; changing plan charges the full price of the new one now and
 * starts its cycle today, which the dialog says plainly.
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
  /** Confirming the price a price change announced: a card subscription. */
  priceChange?: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('subscription.subscribe');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const [chosen, setChosen] = useState<Method | null>(null);
  const card = useQuery({ queryKey: PAYMENT_METHOD_QUERY_KEY, queryFn: api.paymentMethod });
  const transfer = useQuery({
    queryKey: TRANSFER_INSTRUCTIONS_QUERY_KEY,
    queryFn: api.transferInstructions,
  });

  const cardOn = !!card.data && card.data.enabled && !card.data.ineligible;
  const transferOn = !priceChange && !!transfer.data?.available;
  const method: Method | null = chosen ?? (cardOn ? 'card' : transferOn ? 'transfer' : null);
  const loaded = !!card.data && !!transfer.data;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={
          priceChange
            ? t('titlePriceChange')
            : plan === subscription.plan && paymentIsDue(subscription)
              ? t('titlePay', { plan: tNames(plan) })
              : t('title', { plan: tNames(plan) })
        }
        description={t('description', { interval: tIntervals(billingInterval).toLowerCase() })}
        closeLabel={t('close')}
        className="max-w-lg"
      >
        {!loaded ? (
          <QueryStatus
            isPending={card.isPending || transfer.isPending}
            error={card.error ?? transfer.error}
          />
        ) : method === null ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t('noMethod')}
            </p>
            <div className="flex justify-end">
              <Button variant="outline" onClick={onClose}>
                {t('close')}
              </Button>
            </div>
          </>
        ) : (
          <>
            {cardOn && transferOn && <MethodChoice method={method} onChange={setChosen} />}
            {method === 'card' ? (
              <CardPayment
                subscription={subscription}
                plan={plan}
                billingInterval={billingInterval}
                priceChange={priceChange}
                onClose={onClose}
              />
            ) : (
              <TransferPayment
                plan={plan}
                billingInterval={billingInterval}
                instructions={transfer.data!}
                changesPlan={!!subscription.term || !subscription.prepaid}
                onClose={onClose}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Card or bank transfer: each says what it means for the one paying. */
function MethodChoice({
  method,
  onChange,
}: {
  method: Method;
  onChange: (method: Method) => void;
}) {
  const t = useTranslations('subscription.subscribe.method');
  return (
    <div role="radiogroup" aria-label={t('label')} className="grid gap-2 sm:grid-cols-2">
      {(['card', 'transfer'] as const).map((value) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={method === value}
          onClick={() => onChange(value)}
          className={cn(
            'flex flex-col gap-1 rounded-lg border p-3 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            method === value ? 'border-primary bg-primary/5' : 'hover:bg-accent',
          )}
        >
          <span className="font-medium">{t(`${value}.title`)}</span>
          <span className="text-muted-foreground">{t(`${value}.help`)}</span>
        </button>
      ))}
    </div>
  );
}

/** Paying by card: the quote, and the processor's page to enter it. */
function CardPayment({
  subscription,
  plan,
  billingInterval,
  priceChange,
  onClose,
}: {
  subscription: Subscription;
  plan: OfferedPlanId;
  billingInterval: BillingInterval;
  priceChange: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('subscription.subscribe');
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
  if (!data) return <QueryStatus isPending={quote.isPending} error={quote.error} />;
  const chargedLater = !data.chargedNow;

  return (
    <>
      <QuoteLines quote={data.quote} />
      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
        {chargedLater ? (
          <li>{t('notToday', { date: date(data.firstChargeOn) })}</li>
        ) : (
          <li>{t('chargedToday', { amount: formatPesos(data.quote.total) })}</li>
        )}
        <li>
          {t('renews', {
            day: data.renewalDay,
            interval: billingInterval,
            amount: formatPesos(data.quote.total),
          })}
        </li>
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
  );
}
