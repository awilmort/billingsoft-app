'use client';

import type { Charge, GenerateChargeResponse, PaymentResponse } from '@billingsoft/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, Play, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, FormField, SelectField } from '@/components/auth/form-parts';
import { ChargeDialog } from '@/components/platform/billing/charge-dialog';
import {
  BILLING_QUERY_KEY,
  BillingTable,
  ChargeStatusBadge,
  CheckboxField,
  currentPeriod,
  EmptyRow,
  Pager,
  previousPeriod,
  Th,
  usePeriodLabel,
  useRefreshBilling,
} from '@/components/platform/billing/billing-ui';
import { GenerateChargeDialog } from '@/components/platform/billing/generate-charge-dialog';
import { RecordPaymentDialog } from '@/components/platform/billing/record-payment-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useCalendarDate } from '@/lib/use-moment';

const COLUMNS = 8;

/** Every charge: who owes what for which month, with the payment dialog a click away. */
export function ChargesTab({ issuerReady }: { issuerReady: boolean }) {
  const t = useTranslations('platform.billing.charges');
  const tGenerate = useTranslations('platform.billing.generate');
  const tRecord = useTranslations('platform.billing.record');
  const tCommon = useTranslations('platform.billing.common');
  const periodLabel = usePeriodLabel();
  const calendarDate = useCalendarDate();
  const refresh = useRefreshBilling();
  const [status, setStatus] = useState('');
  const [period, setPeriod] = useState('');
  const [overdue, setOverdue] = useState(false);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [paying, setPaying] = useState<Charge | null>(null);
  const [generating, setGenerating] = useState(false);
  const [confirmingRun, setConfirmingRun] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialogNotice, setDialogNotice] = useState<string | undefined>();

  const charges = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'charges', { status, period, overdue, page }],
    queryFn: () =>
      platformApi.charges({
        status: status || undefined,
        period: /^\d{4}-\d{2}$/.test(period) ? period : undefined,
        overdue,
        page,
      }),
  });
  const monthToCharge = previousPeriod(currentPeriod());
  const run = useMutation({
    mutationFn: platformApi.runBilling,
    onSuccess: async (summary) => {
      setConfirmingRun(false);
      setNotice(t('runDone', { ...summary, month: periodLabel(summary.period) }));
      await refresh();
    },
  });

  const reset =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setPage(1);
    };

  function generated({ charge, created, reason }: GenerateChargeResponse) {
    setGenerating(false);
    setNotice(
      created
        ? tGenerate('created', { number: charge!.number })
        : reason === 'exists'
          ? tGenerate('existed', { number: charge!.number })
          : reason === 'not_chargeable'
            ? tGenerate('notChargeable')
            : tGenerate('nothing'),
    );
    if (charge) setOpenId(charge.id);
    void refresh();
  }

  function recorded({ payment, charge }: PaymentResponse) {
    setPaying(null);
    setDialogNotice(
      payment.ecf
        ? tRecord('doneWithEcf', { encf: payment.ecf.encf })
        : tRecord('doneNoEcf', { reason: payment.ecfError ?? '' }),
    );
    setOpenId(charge.id);
    void refresh();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <SelectField
            label={t('filters.status')}
            value={status}
            onChange={(event) => reset(setStatus)(event.target.value)}
            options={[
              { value: '', label: tCommon('all') },
              ...(['open', 'partial', 'paid', 'void', 'refunded'] as const).map((value) => ({
                value,
                label: t(`status.${value}`),
              })),
            ]}
          />
          <FormField
            label={t('filters.month')}
            type="month"
            value={period}
            onChange={(event) => reset(setPeriod)(event.target.value)}
          />
          <CheckboxField
            label={t('filters.overdue')}
            checked={overdue}
            onChange={reset(setOverdue)}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setConfirmingRun(true)}>
            <Play aria-hidden />
            {t('run')}
          </Button>
          <Button onClick={() => setGenerating(true)}>
            <Plus aria-hidden />
            {t('generate')}
          </Button>
        </div>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm">
          {notice}
        </p>
      )}
      {charges.isError && <FormError error={charges.error} />}

      <BillingTable caption={t('columns.number')}>
        <thead className="border-b text-muted-foreground">
          <tr>
            <Th>{t('columns.number')}</Th>
            <Th>{t('columns.organization')}</Th>
            <Th>{t('columns.month')}</Th>
            <Th align="right">{t('columns.total')}</Th>
            <Th align="right">{t('columns.balance')}</Th>
            <Th>{t('columns.due')}</Th>
            <Th>{t('columns.status')}</Th>
            <Th />
          </tr>
        </thead>
        <tbody className="divide-y">
          {charges.isPending && (
            <EmptyRow columns={COLUMNS}>
              <Loader2 className="mx-auto size-5 animate-spin" aria-hidden />
            </EmptyRow>
          )}
          {charges.data?.items.length === 0 && <EmptyRow columns={COLUMNS}>{t('empty')}</EmptyRow>}
          {charges.data?.items.map((charge) => (
            <tr key={charge.id} className="hover:bg-muted/40">
              <td className="px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    setDialogNotice(undefined);
                    setOpenId(charge.id);
                  }}
                  className="font-mono text-xs font-medium text-primary-deep underline-offset-4 hover:underline"
                >
                  {charge.number}
                </button>
              </td>
              <td className="px-4 py-3">{charge.organization.razonSocial}</td>
              <td className="px-4 py-3 capitalize">{periodLabel(charge.period)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{formatPesos(charge.total)}</td>
              <td className="px-4 py-3 text-right tabular-nums">
                {charge.status !== 'void' && charge.balance > 0 ? (
                  <strong>{formatPesos(charge.balance)}</strong>
                ) : (
                  tCommon('none')
                )}
              </td>
              <td className="px-4 py-3">{calendarDate(charge.dueDate)}</td>
              <td className="px-4 py-3">
                <ChargeStatusBadge charge={charge} />
              </td>
              <td className="px-4 py-3 text-right">
                {(charge.status === 'open' || charge.status === 'partial') && (
                  <Button variant="outline" size="sm" onClick={() => setPaying(charge)}>
                    {t('pay')}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </BillingTable>
      {charges.data && (
        <Pager
          page={page}
          pageSize={charges.data.pageSize}
          total={charges.data.total}
          onPage={setPage}
        />
      )}

      <ChargeDialog
        chargeId={openId}
        onClose={() => setOpenId(null)}
        onRecordPayment={setPaying}
        notice={dialogNotice}
      />
      <RecordPaymentDialog
        charge={paying}
        issuerReady={issuerReady}
        onClose={() => setPaying(null)}
        onRecorded={recorded}
      />
      <GenerateChargeDialog
        open={generating}
        onClose={() => setGenerating(false)}
        onGenerated={generated}
      />

      <Dialog
        open={confirmingRun}
        onOpenChange={(open) => !open && !run.isPending && setConfirmingRun(false)}
      >
        <DialogContent
          title={t('runTitle')}
          description={t('runBody', { month: periodLabel(monthToCharge) })}
          closeLabel={tCommon('close')}
        >
          <FormError error={run.error} />
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => setConfirmingRun(false)}
              disabled={run.isPending}
            >
              {tCommon('cancel')}
            </Button>
            <Button onClick={() => run.mutate()} disabled={run.isPending}>
              {run.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {t('runConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
