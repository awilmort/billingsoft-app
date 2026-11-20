'use client';

import type { Charge, Payment } from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { DocumentStatusBadge } from '@/components/tenant/billing/document-status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DOMINICAN_TIME_ZONE } from '@/lib/use-moment';

/** Every Billing query is under this key, so one call refreshes whatever a change touched. */
export const BILLING_QUERY_KEY = ['platform', 'billing'] as const;

/** Refreshes everything the Billing section shows: a charge, a payment or a price changed. */
export function useRefreshBilling() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY });
}

/** Today in Dominican time, `YYYY-MM-DD`. */
export const dominicanToday = (now = new Date()): string =>
  now.toLocaleDateString('en-CA', { timeZone: DOMINICAN_TIME_ZONE });

/** Today's month in Dominican time, `YYYY-MM`. */
export const currentPeriod = (now = new Date()): string => dominicanToday(now).slice(0, 7);

/** The month before `period` (`YYYY-MM`). */
export function previousPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

/** The month a charge is for, as the reader writes it: `noviembre de 2026`. */
export function usePeriodLabel() {
  const format = useFormatter();
  return (period: string) =>
    format.dateTime(new Date(`${period}-15T12:00:00Z`), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
}

/** Where a charge stands, in words, with whether it is overdue. */
export function ChargeStatusBadge({ charge }: { charge: Pick<Charge, 'status' | 'overdue'> }) {
  const t = useTranslations('platform.billing.charges');
  const variant =
    charge.status === 'paid'
      ? 'success'
      : charge.status === 'void' || charge.status === 'refunded'
        ? 'neutral'
        : charge.overdue
          ? 'destructive'
          : charge.status === 'partial'
            ? 'warning'
            : 'neutral';
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant={variant}>{t(`status.${charge.status}`)}</Badge>
      {charge.overdue && <Badge variant="destructive">{t('overdue')}</Badge>}
    </span>
  );
}

/** The e-CF of a payment, its DGII status, or why it has none. */
export function EcfCell({ payment }: { payment: Payment }) {
  const t = useTranslations('platform.billing.payments');
  if (!payment.ecf) {
    return (
      <div className="flex flex-col gap-1">
        <Badge variant={payment.status === 'reversed' ? 'neutral' : 'warning'}>{t('noEcf')}</Badge>
        {payment.ecfError && (
          <span className="max-w-xs text-xs text-destructive">{payment.ecfError}</span>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <code className="text-xs">{payment.ecf.encf}</code>
      <DocumentStatusBadge status={payment.ecf.status} />
      {payment.ecf.messages?.map((message) => (
        <span
          key={`${message.code}${message.message}`}
          className="max-w-xs text-xs text-destructive"
        >
          {message.code && `${message.code}: `}
          {message.message}
        </span>
      ))}
    </div>
  );
}

/** A table the page can scroll sideways when it is wider than the screen, reachable by keyboard. */
export function BillingTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div
      className="overflow-x-auto rounded-xl border bg-card"
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export const Th = ({
  children,
  align = 'left',
}: {
  children?: ReactNode;
  align?: 'left' | 'right';
}) => (
  <th scope="col" className={`px-4 py-3 font-medium ${align === 'right' ? 'text-right' : ''}`}>
    {children}
  </th>
);

/** A row of a table with nothing to show, or still loading. */
export function EmptyRow({ columns, children }: { columns: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={columns} className="px-4 py-8 text-center text-muted-foreground">
        {children}
      </td>
    </tr>
  );
}

/** Previous and next, and what part of the list is showing. */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('platform.billing.common');
  const tCommon = useTranslations('common');
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav
      className="flex flex-wrap items-center justify-between gap-3 text-sm"
      aria-label="Paginación"
    >
      <p className="text-muted-foreground" aria-live="polite">
        {t('range', { from, to, total })}
      </p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {tCommon('previous')}
        </Button>
        <Button variant="outline" size="sm" disabled={to >= total} onClick={() => onPage(page + 1)}>
          {tCommon('next')}
        </Button>
      </div>
    </nav>
  );
}

/** A labeled checkbox, wired up for screen readers, with an optional hint under it. */
export function CheckboxField({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={id}
        className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium"
      >
        <input
          id={id}
          type="checkbox"
          className="size-5 accent-primary"
          checked={checked}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="pl-8 text-sm text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
