'use client';

import {
  METHODS_NEEDING_REFERENCE,
  PAYMENT_METHODS,
  type Charge,
  type PaymentMethod,
  type PaymentResponse,
} from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField, TextAreaField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSubmit } from '@/lib/use-submit';
import { dominicanToday } from './billing-ui';

/** Midday in Santo Domingo on `date` (`YYYY-MM-DD`): the instant a day's payment is recorded at. */
const noonOf = (date: string) => new Date(`${date}T12:00:00-04:00`).toISOString();

/**
 * Records money received against a charge. Saving issues the e-CF (an E31 for what was received),
 * which the dialog says before it is saved, and says when BillingSoft cannot issue it yet.
 */
export function RecordPaymentDialog({
  charge,
  issuerReady,
  onClose,
  onRecorded,
}: {
  charge: Charge | null;
  issuerReady: boolean;
  onClose: () => void;
  onRecorded: (response: PaymentResponse) => void;
}) {
  return (
    <RecordPaymentForm
      key={charge?.id ?? 'none'}
      charge={charge}
      issuerReady={issuerReady}
      onClose={onClose}
      onRecorded={onRecorded}
    />
  );
}

function RecordPaymentForm({
  charge,
  issuerReady,
  onClose,
  onRecorded,
}: {
  charge: Charge | null;
  issuerReady: boolean;
  onClose: () => void;
  onRecorded: (response: PaymentResponse) => void;
}) {
  const t = useTranslations('platform.billing.record');
  const tMethods = useTranslations('platform.billing.methods');
  const tCommon = useTranslations('platform.billing.common');
  const [amount, setAmount] = useState(charge ? String(charge.balance) : '');
  const [today] = useState(() => dominicanToday());
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState<PaymentMethod>('transfer');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    const response = await platformApi.recordPayment(charge!.id, {
      amount: Number(amount),
      paidAt: noonOf(date),
      method,
      ...(reference.trim() && { reference: reference.trim() }),
      ...(notes.trim() && { notes: notes.trim() }),
    });
    onRecorded(response);
  });

  const received = Number(amount);
  const partial = charge && Number.isFinite(received) && received > 0 && received < charge.balance;
  const needsReference = METHODS_NEEDING_REFERENCE.includes(method);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await submit();
  }

  return (
    <Dialog open={!!charge} onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={t('title')}
        description={charge ? `${charge.number} · ${charge.organization.razonSocial}` : undefined}
        closeLabel={tCommon('close')}
      >
        {charge && (
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            <FormField
              label={t('amount')}
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              hint={t('balance', { amount: formatPesos(charge.balance) })}
              error={fieldErrors.amount}
              required
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                label={t('date')}
                type="date"
                max={today}
                value={date}
                onChange={(event) => setDate(event.target.value)}
                error={fieldErrors.paidAt}
                required
              />
              <SelectField
                label={t('method')}
                value={method}
                onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                options={PAYMENT_METHODS.map((value) => ({ value, label: tMethods(value) }))}
                error={fieldErrors.method}
              />
            </div>
            <FormField
              label={t('reference')}
              hint={t('referenceHelp')}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              error={fieldErrors.reference}
              required={needsReference}
            />
            <TextAreaField
              label={t('notes')}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              error={fieldErrors.notes}
            />
            {partial && (
              <p className="text-sm text-muted-foreground">
                {t('partial', { amount: formatPesos(charge.balance - received) })}
              </p>
            )}
            <p className="rounded-lg bg-muted p-3 text-sm">
              {issuerReady ? t('willIssue') : t('cannotIssue')}
            </p>
            <FormError error={error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={pending || !amount}>
                {pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('save')}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
