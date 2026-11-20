'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, SelectField } from '@/components/auth/form-parts';
import {
  BILLING_QUERY_KEY,
  BillingTable,
  CheckboxField,
  EcfCell,
  EmptyRow,
  Pager,
  Th,
  useRefreshBilling,
} from '@/components/platform/billing/billing-ui';
import { PaymentActions } from '@/components/platform/billing/payment-actions';
import { Badge } from '@/components/ui/badge';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';

const COLUMNS = 7;

/**
 * Every payment received, with the e-CF it issued. “Without e-CF only” lists the ones that still
 * need one, which is what to look at first.
 */
export function PaymentsTab() {
  const t = useTranslations('platform.billing.payments');
  const tCommon = useTranslations('platform.billing.common');
  const tMethods = useTranslations('platform.billing.methods');
  const moment = useMoment();
  const refresh = useRefreshBilling();
  const [status, setStatus] = useState('');
  const [missing, setMissing] = useState(false);
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const payments = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'payments', { status, missing, page }],
    queryFn: () =>
      platformApi.payments({
        status: status || undefined,
        ecf: missing ? 'missing' : undefined,
        page,
      }),
    // DGII answers an e-CF a few seconds after it is sent: until it has, the table asks again.
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (payment) =>
          payment.ecf?.status === 'in_process' ||
          payment.ecf?.status === 'signed' ||
          payment.reversal?.creditNote?.status === 'in_process',
      )
        ? 4_000
        : false,
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <SelectField
          label={t('filters.status')}
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={[
            { value: '', label: tCommon('all') },
            { value: 'recorded', label: t('status.recorded') },
            { value: 'reversed', label: t('status.reversed') },
          ]}
        />
        <CheckboxField
          label={t('filters.onlyMissing')}
          checked={missing}
          onChange={(checked) => {
            setMissing(checked);
            setPage(1);
          }}
        />
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm">
          {notice}
        </p>
      )}
      {problem && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          {problem}
        </p>
      )}
      {payments.isError && <FormError error={payments.error} />}

      <BillingTable caption={t('columns.amount')}>
        <thead className="border-b text-muted-foreground">
          <tr>
            <Th>{t('columns.date')}</Th>
            <Th>{t('columns.organization')}</Th>
            <Th>{t('columns.charge')}</Th>
            <Th>{t('columns.method')}</Th>
            <Th align="right">{t('columns.amount')}</Th>
            <Th>{t('columns.ecf')}</Th>
            <Th />
          </tr>
        </thead>
        <tbody className="divide-y">
          {payments.isPending && (
            <EmptyRow columns={COLUMNS}>
              <Loader2 className="mx-auto size-5 animate-spin" aria-hidden />
            </EmptyRow>
          )}
          {payments.data?.items.length === 0 && <EmptyRow columns={COLUMNS}>{t('empty')}</EmptyRow>}
          {payments.data?.items.map((payment) => (
            <tr
              key={payment.id}
              className={payment.status === 'reversed' ? 'opacity-60' : undefined}
            >
              <td className="px-4 py-3">{moment(payment.paidAt)}</td>
              <td className="px-4 py-3">{payment.organization.razonSocial}</td>
              <td className="px-4 py-3">
                <code className="text-xs">{payment.charge.number}</code>
              </td>
              <td className="px-4 py-3">
                {tMethods(payment.method)}
                {payment.reference && (
                  <span className="block text-xs text-muted-foreground">{payment.reference}</span>
                )}
                {payment.source !== 'manual' && (
                  <Badge className="mt-1">{t(`source.${payment.source}`)}</Badge>
                )}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">{formatPesos(payment.amount)}</td>
              <td className="px-4 py-3">
                <EcfCell payment={payment} />
                {payment.status === 'reversed' && payment.reversal && (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t('reversedWhy', { reason: payment.reversal.reason })}
                    {payment.reversal.creditNote &&
                      ` · ${t('creditNote', { encf: payment.reversal.creditNote.encf })}`}
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right">
                <PaymentActions
                  payment={payment}
                  onChanged={(message) => {
                    setNotice(message);
                    setProblem(null);
                    void refresh();
                  }}
                  onError={(message) => {
                    setProblem(message);
                    setNotice(null);
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </BillingTable>
      {payments.data && (
        <Pager
          page={page}
          pageSize={payments.data.pageSize}
          total={payments.data.total}
          onPage={setPage}
        />
      )}
    </div>
  );
}
