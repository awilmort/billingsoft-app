'use client';

import type {
  BillingInterval,
  OfferedPlanId,
  TransferInstructionsResponse,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { CHARGES_QUERY_KEY } from '@/components/tenant/subscription/query-keys';
import { QuoteLines } from '@/components/tenant/subscription/quote-lines';
import { TransferInstructions } from '@/components/tenant/subscription/transfer-instructions';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSubmit } from '@/lib/use-submit';

/**
 * Subscribing to a plan to pay by bank transfer: what it comes to (the price and ITBIS, no card
 * fee), where to send the money and the receipt, and the button to say it was sent. From then on the
 * Organization works; an operator confirms the transfer in the bank, and one not confirmed within a
 * few days of the due date is locked, which the dialog says plainly.
 */
export function TransferPayment({
  plan,
  billingInterval,
  instructions,
  changesPlan,
  onClose,
}: {
  plan: OfferedPlanId;
  billingInterval: BillingInterval;
  instructions: TransferInstructionsResponse;
  /** It already has a paid plan, which this replaces from today. */
  changesPlan: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('subscription.transfer');
  const queryClient = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  const [done, setDone] = useState(false);
  const quote = useQuery({
    queryKey: ['subscription', 'transfer-quote', plan, billingInterval],
    queryFn: () => api.transferQuote({ plan, billingInterval }),
  });
  const send = useSubmit(async () => {
    await api.startTransfer({ plan, billingInterval, acceptTerms: true });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: CHARGES_QUERY_KEY }),
    ]);
    setDone(true);
  });

  if (done) {
    return (
      <>
        <p role="status" className="text-sm">
          {t('done')}
        </p>
        <div className="flex justify-end">
          <Button onClick={onClose}>{t('close')}</Button>
        </div>
      </>
    );
  }
  if (!quote.data) return <QueryStatus isPending={quote.isPending} error={quote.error} />;

  return (
    <>
      <QuoteLines quote={quote.data.quote} />
      <TransferInstructions data={instructions} />
      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
        <li>{t('startsToday')}</li>
        <li>{t('everyCycle', { interval: billingInterval })}</li>
        <li>{t('lockWarning')}</li>
        {changesPlan && <li className="text-foreground">{t('changeNote')}</li>}
      </ul>
      <TermsCheckbox
        checked={accepted}
        onChange={setAccepted}
        disabled={send.pending}
        label={t('termsLabel')}
      />
      <FormError error={send.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose} disabled={send.pending}>
          {t('cancel')}
        </Button>
        <Button disabled={!accepted || send.pending} onClick={() => void send.submit()}>
          {send.pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('sent', { amount: formatPesos(quote.data.quote.total) })}
        </Button>
      </div>
    </>
  );
}
