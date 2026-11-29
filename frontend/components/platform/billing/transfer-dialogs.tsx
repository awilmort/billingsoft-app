'use client';

import {
  approveTransferRequestSchema,
  rejectTransferRequestSchema,
  type BillingRequest,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, TextAreaField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY, dominicanToday } from '@/components/platform/billing/billing-ui';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

type Transfer = NonNullable<BillingRequest['transfer']>;

/** Midday in Santo Domingo on `date` (`YYYY-MM-DD`): the instant a day's payment is recorded at. */
const noonOf = (date: string) => new Date(`${date}T12:00:00-04:00`).toISOString();

/**
 * The transfer an Organization said it made is in the bank: the operator writes the reference the
 * bank gives it and, if it is not today's, the day the money arrived. Saving records the payment
 * against the charge, which issues its e-CF and lifts any lock the charge caused.
 */
export function ApproveTransferDialog({
  request,
  onClose,
}: {
  request: BillingRequest & { transfer: Transfer };
  onClose: () => void;
}) {
  const t = useTranslations('platform.billing.requests.approve');
  const tCommon = useTranslations('platform.billing.common');
  const queryClient = useQueryClient();
  const [today] = useState(() => dominicanToday());
  const [date, setDate] = useState(today);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    approveTransferRequestSchema,
    async (values) => {
      await platformApi.approveTransfer(request.transfer.id, values);
      await queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY });
      onClose();
    },
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await submit({
      reference,
      paidAt: noonOf(date),
      ...(notes.trim() && { notes }),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description', {
          organization: request.organization.razonSocial,
          amount: formatPesos(request.transfer.amount),
          number: request.transfer.charge.number,
        })}
        closeLabel={tCommon('close')}
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <FormField
            label={t('reference')}
            hint={t('referenceHelp')}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            error={fieldErrors.reference}
            required
          />
          <FormField
            label={t('date')}
            type="date"
            max={today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            error={fieldErrors.paidAt}
            required
          />
          <TextAreaField
            label={t('notes')}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            error={fieldErrors.notes}
          />
          <p className="rounded-lg bg-muted p-3 text-sm">{t('willRecord')}</p>
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('confirm')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The transfer is not in the bank: the operator says why, and the Organization is told. The charge
 * stays owing; if the Organization was in the wrong, the operator contacts it and may lock it.
 */
export function RejectTransferDialog({
  request,
  onClose,
}: {
  request: BillingRequest & { transfer: Transfer };
  onClose: () => void;
}) {
  const t = useTranslations('platform.billing.requests.reject');
  const tCommon = useTranslations('platform.billing.common');
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    rejectTransferRequestSchema,
    async (values) => {
      await platformApi.rejectTransfer(request.transfer.id, values);
      await queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY });
      onClose();
    },
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await submit({ reason });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description', {
          organization: request.organization.razonSocial,
          amount: formatPesos(request.transfer.amount),
          number: request.transfer.charge.number,
        })}
        closeLabel={tCommon('close')}
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <TextAreaField
            label={t('reason')}
            hint={t('reasonHelp')}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            error={fieldErrors.reason}
            required
          />
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={pending}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('confirm')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
