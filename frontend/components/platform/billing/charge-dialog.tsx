'use client';

import type { Charge, ChargeDetailResponse, PaymentResponse } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, TextAreaField } from '@/components/auth/form-parts';
import {
  BILLING_QUERY_KEY,
  ChargeStatusBadge,
  EcfCell,
  usePeriodLabel,
  useRefreshBilling,
} from '@/components/platform/billing/billing-ui';
import { PaymentActions } from '@/components/platform/billing/payment-actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { useCalendarDate, useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

/**
 * One charge in full: who owes it, what for line by line, what has been paid against it and the
 * e-CF each payment issued. From here a payment is recorded, the charge is emailed again, or, when
 * nothing has been paid, voided.
 */
export function ChargeDialog({
  chargeId,
  onClose,
  onRecordPayment,
  notice,
}: {
  chargeId: string | null;
  onClose: () => void;
  onRecordPayment: (charge: Charge) => void;
  notice?: string;
}) {
  const t = useTranslations('platform.billing.charge');
  const tCharges = useTranslations('platform.billing.charges');
  const tPayments = useTranslations('platform.billing.payments');
  const tCommon = useTranslations('platform.billing.common');
  const tMethods = useTranslations('platform.billing.methods');
  const periodLabel = usePeriodLabel();
  const calendarDate = useCalendarDate();
  const moment = useMoment();
  const refresh = useRefreshBilling();
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');

  const detail = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'charge', chargeId],
    queryFn: (): Promise<ChargeDetailResponse> => platformApi.charge(chargeId!),
    enabled: !!chargeId,
  });
  const email = useSubmit(async () => {
    await platformApi.notifyCharge(chargeId!);
    setMessage(t('emailed'));
    setProblem(null);
    await refresh();
  });
  const collection = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'collections', 'health'],
    queryFn: platformApi.collectionHealth,
  });
  const payLink = useSubmit(async () => {
    const link = await platformApi.payLink(chargeId!);
    setMessage(link.emailed ? t('payLinkSent') : t('payLinkNoEmail'));
    setProblem(null);
  });
  const voidCharge = useSubmit(async () => {
    await platformApi.voidCharge(chargeId!, { reason: reason.trim() });
    setVoiding(false);
    setReason('');
    setMessage(t('voided'));
    await refresh();
  });

  const charge = detail.data?.charge;
  const open = !!chargeId;
  const canPay = charge && (charge.status === 'open' || charge.status === 'partial');
  const canVoid =
    charge &&
    charge.status !== 'void' &&
    !detail.data!.payments.some((p) => p.status === 'recorded');

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        <DialogContent
          title={charge ? t('title', { number: charge.number }) : t('title', { number: '…' })}
          description={charge ? t('due', { date: calendarDate(charge.dueDate) }) : undefined}
          closeLabel={tCommon('close')}
          className="max-h-[90vh] max-w-2xl overflow-y-auto"
        >
          {detail.isPending && (
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          )}
          {detail.isError && <FormError error={detail.error} />}
          {notice && (
            <p
              role="status"
              className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm"
            >
              {notice}
            </p>
          )}
          {message && (
            <p
              role="status"
              className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm"
            >
              {message}
            </p>
          )}
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}

          {charge && detail.data && (
            <div className="flex flex-col gap-5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium">
                    <Link
                      href={`${ORGANIZATIONS_PATH}/${charge.organization.id}`}
                      className="text-primary-deep underline-offset-4 hover:underline"
                    >
                      {charge.organization.razonSocial}
                    </Link>
                  </p>
                  <p className="text-muted-foreground">
                    {charge.organization.rnc} · {periodLabel(charge.period)}
                  </p>
                </div>
                <ChargeStatusBadge charge={charge} />
              </div>

              {charge.status === 'void' && charge.voidReason && (
                <p className="rounded-lg bg-muted p-3">
                  {t('voidedWhy', { reason: charge.voidReason })}
                </p>
              )}

              <section aria-labelledby="charge-lines" className="flex flex-col gap-2">
                <h3 id="charge-lines" className="font-semibold">
                  {t('lines')}
                </h3>
                <ul className="divide-y rounded-lg border">
                  {charge.lines.map((line, index) => (
                    <li key={index} className="flex items-start justify-between gap-4 p-3">
                      <span>
                        {line.description}
                        {line.quantity > 1 && (
                          <span className="block text-xs text-muted-foreground">
                            {t('quantity', {
                              count: line.quantity,
                              unit: formatPesos(line.amount / line.quantity),
                            })}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums">{formatPesos(line.amount)}</span>
                    </li>
                  ))}
                </ul>
                <dl className="ml-auto grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-right tabular-nums">
                  <dt className="text-muted-foreground">{t('subtotal')}</dt>
                  <dd>{formatPesos(charge.subtotal)}</dd>
                  {charge.itbis > 0 && (
                    <>
                      <dt className="text-muted-foreground">{t('itbis')}</dt>
                      <dd>{formatPesos(charge.itbis)}</dd>
                    </>
                  )}
                  <dt className="font-semibold">{t('total')}</dt>
                  <dd className="font-semibold">{formatPesos(charge.total)}</dd>
                  <dt className="text-muted-foreground">{t('paid')}</dt>
                  <dd>{formatPesos(charge.paidAmount)}</dd>
                  <dt className="font-semibold">{t('balance')}</dt>
                  <dd className="font-semibold">{formatPesos(charge.balance)}</dd>
                </dl>
              </section>

              <section aria-labelledby="charge-payments" className="flex flex-col gap-2">
                <h3 id="charge-payments" className="font-semibold">
                  {t('payments')}
                </h3>
                {detail.data.payments.length === 0 ? (
                  <p className="text-muted-foreground">{t('noPayments')}</p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {detail.data.payments.map((payment) => (
                      <li
                        key={payment.id}
                        className={`flex flex-wrap items-center justify-between gap-3 p-3 ${payment.status === 'reversed' ? 'opacity-60' : ''}`}
                      >
                        <div className="flex flex-col gap-0.5">
                          <span className="tabular-nums">
                            {formatPesos(payment.amount)} · {tMethods(payment.method)}
                            {payment.reference ? ` · ${payment.reference}` : ''}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {moment(payment.paidAt)}
                            {payment.status === 'reversed' && payment.reversal
                              ? ` · ${tPayments('reversedWhy', { reason: payment.reversal.reason })}`
                              : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {payment.status === 'reversed' && (
                            <Badge>{tPayments('status.reversed')}</Badge>
                          )}
                          <EcfCell payment={payment} />
                          <PaymentActions
                            payment={payment}
                            onChanged={(text) => {
                              setMessage(text);
                              setProblem(null);
                              void refresh();
                            }}
                            onError={setProblem}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <p className="text-xs text-muted-foreground">
                {charge.notifiedAt
                  ? t('notified', { date: moment(charge.notifiedAt) })
                  : t('notNotified')}
              </p>

              {charge.status !== 'void' && (
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => void email.submit()}
                    disabled={email.pending}
                  >
                    {email.pending && <Loader2 className="animate-spin" aria-hidden />}
                    {t('email')}
                  </Button>
                  {canPay && collection.data?.enabled && (
                    <Button
                      variant="outline"
                      onClick={() => void payLink.submit()}
                      disabled={payLink.pending}
                    >
                      {payLink.pending && <Loader2 className="animate-spin" aria-hidden />}
                      {t('payLink')}
                    </Button>
                  )}
                  {canVoid && (
                    <Button variant="outline" onClick={() => setVoiding(true)}>
                      {t('void')}
                    </Button>
                  )}
                  {canPay && (
                    <Button onClick={() => onRecordPayment(charge)}>{tCharges('pay')}</Button>
                  )}
                </div>
              )}
              <FormError error={email.error ?? payLink.error} />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={voiding}
        onOpenChange={(next) => !next && !voidCharge.pending && setVoiding(false)}
      >
        <DialogContent
          title={t('voidTitle')}
          description={t('voidHelp')}
          closeLabel={tCommon('close')}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void voidCharge.submit();
            }}
            noValidate
          >
            <TextAreaField
              label={t('voidReason')}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              error={voidCharge.fieldErrors.reason}
              required
            />
            <FormError error={voidCharge.error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setVoiding(false)}>
                {tCommon('cancel')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={voidCharge.pending || reason.trim().length < 5}
              >
                {voidCharge.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('void')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export type { PaymentResponse };
