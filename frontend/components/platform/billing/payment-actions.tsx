'use client';

import type { Payment } from '@billingsoft/shared';
import { EllipsisVertical, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, TextAreaField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage, paymentEcfUrl, platformApi } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/**
 * What can be done with a payment: issue its e-CF (when it has none, or DGII rejected it), see or
 * download it, email it to the Organization, or reverse the payment. The dialog that reverses says
 * what that does to the e-CF before it is confirmed.
 */
export function PaymentActions({
  payment,
  onChanged,
  onError,
}: {
  payment: Payment;
  /** Called with a message to show, after anything that changed the payment. */
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const t = useTranslations('platform.billing.payments');
  const tCommon = useTranslations('common');
  const tBilling = useTranslations('platform.billing.common');
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState('');

  /** Runs an action, which says what came of it itself; a refusal is shown with its own words. */
  const run = useSubmit(async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      onError(errorMessage(err, tCommon('unexpectedError')));
    }
  });
  const reverse = useSubmit(async () => {
    await platformApi.reversePayment(payment.id, { reason: reason.trim() });
    setReversing(false);
    setReason('');
    onChanged(t('reversed'));
  });

  if (payment.status === 'reversed') return null;
  const needsEcf = !payment.ecf || payment.ecf.status === 'rejected';

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('actions')} disabled={run.pending}>
            {run.pending ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <EllipsisVertical aria-hidden />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {needsEcf && (
            <DropdownMenuItem
              onSelect={() =>
                void run.submit(async () => {
                  const { payment: updated } = await platformApi.issuePaymentEcf(payment.id);
                  if (updated.ecf) onChanged(t('ecfIssued', { encf: updated.ecf.encf }));
                  else onError(updated.ecfError ?? tCommon('unexpectedError'));
                })
              }
            >
              {payment.ecf ? t('reissueEcf') : t('issueEcf')}
            </DropdownMenuItem>
          )}
          {payment.ecf && (
            <>
              <DropdownMenuItem asChild>
                <a href={paymentEcfUrl(payment.id, 'pdf')} target="_blank" rel="noopener">
                  {t('viewPdf')}
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={paymentEcfUrl(payment.id, 'xml')} download>
                  {t('downloadXml')}
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  void run.submit(async () => {
                    await platformApi.emailPaymentEcf(payment.id);
                    onChanged(t('ecfEmailed'));
                  })
                }
              >
                {t('emailEcf')}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem onSelect={() => setReversing(true)}>{t('reverse')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={reversing}
        onOpenChange={(open) => !open && !reverse.pending && setReversing(false)}
      >
        <DialogContent
          title={t('reverseTitle')}
          description={
            payment.ecf && payment.ecf.status !== 'rejected'
              ? t('reverseWithNote')
              : t('reverseSimple')
          }
          closeLabel={tBilling('close')}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void reverse.submit();
            }}
            noValidate
          >
            <TextAreaField
              label={t('reverseReason')}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              error={reverse.fieldErrors.reason}
              required
            />
            <FormError error={reverse.error} />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setReversing(false)}
                disabled={reverse.pending}
              >
                {tBilling('cancel')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={reverse.pending || reason.trim().length < 5}
              >
                {reverse.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('reverse')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
