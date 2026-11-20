'use client';

import {
  MAX_PACK_TRANSACTIONS,
  MIN_PACK_TRANSACTIONS,
  usageShare,
  warningLevelOf,
  type Subscription,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Loader2, PackagePlus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { QuoteLines } from '@/components/tenant/subscription/quote-lines';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { useConfirmationWindow } from '@/lib/use-confirmation-window';
import { useSubmit } from '@/lib/use-submit';
import { cn } from '@/lib/utils';

const PRESETS = [MIN_PACK_TRANSACTIONS, 100, 500, 1000] as const;

/**
 * Buying more transactions (`/api/subscription/packs`): shown to an Organization that has paid,
 * with what it has left, what one costs and a button; when its transactions run low it is the first
 * thing on the page. What it buys is paid first and granted when the payment arrives, never expires
 * and is used only once the plan's transactions of the period are gone. Coming back from paying,
 * the page waits for the card processor's confirmation instead of showing a state that is about to
 * change.
 */
export function BuyTransactions({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.packs');
  const params = useSearchParams();
  const returned = params.get('transacciones');
  const orderId = params.get('orden');
  const confirming = useConfirmationWindow();
  const [open, setOpen] = useState(false);
  // The purchase the person comes back from: asked about, not assumed, so the page says it is
  // credited as soon as it is, and stops saying it is waiting.
  const order = useQuery({
    queryKey: ['subscription', 'pack-order', orderId],
    queryFn: () => api.packOrder(orderId!),
    enabled: returned === 'ok' && !!orderId,
    refetchInterval: (state) => (confirming && state.state.data?.status !== 'paid' ? 2_000 : false),
  });
  const credited = order.data?.status === 'paid';
  useQuery({
    queryKey: SUBSCRIPTION_QUERY_KEY,
    queryFn: api.subscription,
    refetchInterval: returned === 'ok' && confirming && !credited ? 2_000 : false,
    initialData: { subscription },
  });

  const { transactions } = subscription;
  const canBuy = subscription.status === 'active' || subscription.status === 'grace';
  const level =
    transactions.included === null
      ? 0
      : warningLevelOf(usageShare(transactions.used, transactions.included, transactions.packs));
  const urgent = level >= 90;

  return (
    <Card id="transacciones" className={cn(urgent && 'border-warning')}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PackagePlus className="size-5" aria-hidden />
          {t('title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {returned === 'ok' && orderId && (
          <p role="status" className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3">
            {credited ? (
              <Check className="size-4 text-success" aria-hidden />
            ) : (
              confirming && <Loader2 className="size-4 animate-spin" aria-hidden />
            )}
            {credited
              ? t('credited', { count: order.data?.quantity ?? 0 })
              : confirming
                ? t('confirming')
                : t('stillProcessing')}
          </p>
        )}
        {returned === 'cancelado' && (
          <p role="status" className="text-muted-foreground">
            {t('cancelledReturn')}
          </p>
        )}
        <p className="text-muted-foreground">{t('lead')}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
          <dt className="text-muted-foreground">{t('balance')}</dt>
          <dd className="tabular-nums font-medium">
            {t('balanceValue', { count: transactions.packs })}
          </dd>
          {transactions.overageUnitPrice !== null && (
            <>
              <dt className="text-muted-foreground">{t('unit')}</dt>
              <dd className="tabular-nums">{formatPesos(transactions.overageUnitPrice)}</dd>
            </>
          )}
        </dl>
        <div>
          {canBuy ? (
            <Button variant={urgent ? 'default' : 'outline'} onClick={() => setOpen(true)}>
              {t('buy')}
            </Button>
          ) : (
            <p className="text-muted-foreground">{t('subscribeFirst')}</p>
          )}
        </div>
      </CardContent>
      {open && <BuyDialog onClose={() => setOpen(false)} />}
    </Card>
  );
}

function BuyDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('subscription.packs');
  const [quantity, setQuantity] = useState(100);
  const [accepted, setAccepted] = useState(false);
  const valid =
    Number.isInteger(quantity) &&
    quantity >= MIN_PACK_TRANSACTIONS &&
    quantity <= MAX_PACK_TRANSACTIONS;
  // The price is asked for once the person stops typing, not at every keystroke.
  const settled = useDeferredValue(quantity);
  const quote = useQuery({
    queryKey: ['subscription', 'pack-quote', settled],
    queryFn: () => api.packQuote(settled),
    enabled: valid && settled === quantity,
  });
  const go = useSubmit(async () => {
    goTo((await api.buyPack({ quantity, acceptTerms: true })).url);
  });

  return (
    <Dialog open onOpenChange={(next) => !next && !go.pending && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        description={t('dialogHelp')}
        closeLabel={t('close')}
        className="max-h-[90vh] max-w-lg overflow-y-auto"
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('presets')}>
          {PRESETS.map((preset) => (
            <Button
              key={preset}
              type="button"
              size="sm"
              variant={quantity === preset ? 'default' : 'outline'}
              onClick={() => setQuantity(preset)}
            >
              {preset.toLocaleString('es-DO')}
            </Button>
          ))}
        </div>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">{t('quantity')}</span>
          <Input
            type="number"
            inputMode="numeric"
            min={MIN_PACK_TRANSACTIONS}
            max={MAX_PACK_TRANSACTIONS}
            value={Number.isNaN(quantity) ? '' : quantity}
            onChange={(event) => setQuantity(event.target.valueAsNumber)}
            aria-invalid={!valid}
          />
          <span className={cn('text-xs', valid ? 'text-muted-foreground' : 'text-destructive')}>
            {t('range', { min: MIN_PACK_TRANSACTIONS, max: MAX_PACK_TRANSACTIONS })}
          </span>
        </label>
        {valid && quote.data && settled === quantity ? (
          <QuoteLines quote={quote.data.quote} />
        ) : (
          valid && (
            <QueryStatus isPending={quote.isPending || settled !== quantity} error={quote.error} />
          )
        )}
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          <li>{t('noExpiry')}</li>
          <li>{t('grantedOnPayment')}</li>
          <li>{t('nextBill')}</li>
        </ul>
        <TermsCheckbox checked={accepted} onChange={setAccepted} disabled={go.pending} />
        <FormError error={go.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={go.pending}>
            {t('cancel')}
          </Button>
          <Button
            disabled={!valid || !accepted || !quote.data || settled !== quantity || go.pending}
            onClick={() => void go.submit()}
          >
            {go.pending && <Loader2 className="animate-spin" aria-hidden />}
            {quote.data ? t('pay', { amount: formatPesos(quote.data.quote.total) }) : t('payShort')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
