'use client';

import type { BillingOverview } from '@billingsoft/shared';
import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { formatPesos } from '@/lib/money';
import { usePeriodLabel } from './billing-ui';

export type BillingTab =
  'charges' | 'payments' | 'requests' | 'organizations' | 'plans' | 'settings' | 'diagnostics';

function Notice({
  tone,
  action,
  onAction,
  children,
}: {
  tone: 'warning' | 'destructive';
  action: string;
  onAction: () => void;
  children: string;
}) {
  return (
    <div
      role="status"
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border p-3 text-sm ${
        tone === 'destructive'
          ? 'border-destructive/40 bg-destructive/5'
          : 'border-warning/40 bg-warning/5'
      }`}
    >
      <TriangleAlert
        className={`size-4 shrink-0 ${tone === 'destructive' ? 'text-destructive' : 'text-warning'}`}
        aria-hidden
      />
      <p className="flex-1">{children}</p>
      <Button variant="outline" size="sm" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}

/** Whole class names, so Tailwind can see them. */
const FIGURE_TONES = {
  destructive: 'text-destructive',
  success: 'text-success',
  warning: 'text-warning',
} as const;

function Figure({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: 'destructive' | 'success' | 'warning';
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border bg-card p-5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd
        className={`text-2xl font-semibold tracking-tight tabular-nums ${tone ? FIGURE_TONES[tone] : ''}`}
      >
        {value}
      </dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}

/**
 * How collection is going: what is owed, what is overdue, what came in this month and the e-CF that
 * need someone, with what is blocking the e-CF (the issuing Organization) above them.
 */
export function OverviewCards({
  overview,
  onNavigate,
}: {
  overview: BillingOverview;
  onNavigate: (tab: BillingTab) => void;
}) {
  const t = useTranslations('platform.billing.overview');
  const periodLabel = usePeriodLabel();
  const toReview = overview.ecf.notIssued + overview.ecf.needAttention;

  return (
    <div className="flex flex-col gap-3">
      {overview.issuer.state !== 'ready' && (
        <Notice tone="warning" action={t('setUp')} onAction={() => onNavigate('settings')}>
          {t('issuerNotReady')}
        </Notice>
      )}
      {overview.requests > 0 && (
        <Notice tone="warning" action={t('answer')} onAction={() => onNavigate('requests')}>
          {t('requests', { count: overview.requests })}
        </Notice>
      )}
      {overview.ecf.notIssued > 0 && (
        <Notice tone="destructive" action={t('review')} onAction={() => onNavigate('payments')}>
          {t('notIssued', { count: overview.ecf.notIssued })}
        </Notice>
      )}
      {overview.ecf.needAttention > 0 && (
        <Notice tone="warning" action={t('review')} onAction={() => onNavigate('payments')}>
          {t('needAttention', { count: overview.ecf.needAttention })}
        </Notice>
      )}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label={t('owed')}
          value={formatPesos(overview.outstanding.balance)}
          hint={t('owedHint', { count: overview.outstanding.count })}
        />
        <Figure
          label={t('overdue')}
          value={formatPesos(overview.overdue.balance)}
          hint={t('overdueHint', { count: overview.overdue.count })}
          tone={overview.overdue.count > 0 ? 'destructive' : undefined}
        />
        <Figure
          label={t('collected')}
          value={formatPesos(overview.collectedThisMonth.amount)}
          hint={t('collectedHint', {
            month: periodLabel(overview.period),
            count: overview.collectedThisMonth.count,
          })}
          tone="success"
        />
        <Figure
          label={t('ecf')}
          value={String(toReview)}
          hint={t('ecfHint')}
          tone={toReview > 0 ? 'warning' : undefined}
        />
      </dl>
    </div>
  );
}
