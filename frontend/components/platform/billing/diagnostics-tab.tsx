'use client';

import type {
  DiagnosticCheck,
  DiagnosticSeverity,
  DiagnosticsResponse,
  EventLogItem,
  OrganizationDiagnostic,
} from '@billingsoft/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, ClipboardCopy, Loader2, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY } from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';

const SEVERITY_VARIANT = {
  ok: 'success',
  info: 'neutral',
  warn: 'warning',
  fail: 'destructive',
} as const satisfies Record<DiagnosticSeverity, string>;

const KEY = [...BILLING_QUERY_KEY, 'collections', 'diagnostics'] as const;

/**
 * Whether HandyPay and BillingSoft agree, for an operator to run when something looks wrong or
 * before trusting a new setup: checks of the configuration and of every subscription, the log of
 * every delivery HandyPay has made and what BillingSoft did with it, and one Organization's
 * subscription at both ends. All of it can be copied as a report with no secret or personal data in
 * it, to take to whoever helps investigate.
 */
export function DiagnosticsTab() {
  const t = useTranslations('platform.billing.diagnostics');
  const [inspected, setInspected] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const diagnostics = useQuery({
    queryKey: [...KEY, 'run'],
    queryFn: platformApi.collectionDiagnostics,
    // Checks reflect the moment they were run: running them again is the button's job.
    staleTime: Infinity,
  });
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const log = useEventLog({ status, type });
  const subscriptions = useQuery({
    queryKey: [...KEY, 'subscriptions'],
    queryFn: platformApi.cardSubscriptions,
  });
  const inspection = useQuery({
    queryKey: [...KEY, 'organization', inspected],
    queryFn: () => platformApi.organizationDiagnostic(inspected!),
    enabled: !!inspected,
    staleTime: 0,
  });

  const copyReport = async () => {
    const report = {
      generatedAt: new Date().toISOString(),
      diagnostics: diagnostics.data,
      organization: inspection.data,
      recentEvents: log.items.slice(0, 30).map((event) => ({ ...event, shape: undefined })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  const refreshAll = () => {
    void diagnostics.refetch();
    void subscriptions.refetch();
    void log.refetch();
    if (inspected) void inspection.refetch();
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">{t('lead')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={refreshAll} disabled={diagnostics.isFetching}>
            {diagnostics.isFetching ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <RefreshCw aria-hidden />
            )}
            {t('run')}
          </Button>
          <Button onClick={() => void copyReport()} disabled={!diagnostics.data}>
            {copied ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
            {copied ? t('copied') : t('copy')}
          </Button>
        </div>
      </div>

      <section
        aria-labelledby="checks"
        className="flex flex-col gap-3 rounded-xl border bg-card p-6"
      >
        <h2 id="checks" className="font-semibold">
          {t('checks.title')}
        </h2>
        {diagnostics.isError && <FormError error={diagnostics.error} />}
        {diagnostics.isPending && (
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        )}
        {diagnostics.data && (
          <Checks data={diagnostics.data} onInspect={(id) => setInspected(id)} />
        )}
      </section>

      <section
        aria-labelledby="subscriptions"
        className="flex flex-col gap-3 rounded-xl border bg-card p-6"
      >
        <h2 id="subscriptions" className="font-semibold">
          {t('subscriptions.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('subscriptions.help')}</p>
        {subscriptions.isError && <FormError error={subscriptions.error} />}
        {subscriptions.data?.items.length === 0 && (
          <p className="text-sm">{t('subscriptions.empty')}</p>
        )}
        {subscriptions.data && subscriptions.data.items.length > 0 && (
          <SubscriptionsTable
            items={subscriptions.data.items}
            inspected={inspected}
            onInspect={setInspected}
          />
        )}
        {inspected && (
          <div className="mt-2 rounded-lg border bg-muted/30 p-4">
            {inspection.isPending && (
              <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
            )}
            {inspection.isError && <FormError error={inspection.error} />}
            {inspection.data && (
              <Inspection data={inspection.data} onClose={() => setInspected(null)} />
            )}
          </div>
        )}
      </section>

      <section
        aria-labelledby="events"
        className="flex flex-col gap-3 rounded-xl border bg-card p-6"
      >
        <h2 id="events" className="font-semibold">
          {t('events.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('events.help')}</p>
        <EventLog log={log} status={status} type={type} onStatus={setStatus} onType={setType} />
      </section>
    </div>
  );
}

function Checks({
  data,
  onInspect,
}: {
  data: DiagnosticsResponse;
  onInspect: (organizationId: string) => void;
}) {
  const t = useTranslations('platform.billing.diagnostics');
  const moment = useMoment();
  const count = (severity: DiagnosticSeverity) =>
    data.checks.filter((check) => check.severity === severity).length;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t('checks.ranAt', { at: moment(data.generatedAt, { time: true }) })} ·{' '}
        {t('checks.summary', { fail: count('fail'), warn: count('warn'), ok: count('ok') })}
      </p>
      <ul className="divide-y rounded-lg border text-sm">
        {[...data.checks]
          .sort(
            (a, b) =>
              (['fail', 'warn', 'info', 'ok'] as const).indexOf(a.severity) -
              (['fail', 'warn', 'info', 'ok'] as const).indexOf(b.severity),
          )
          .map((check) => (
            <CheckRow key={check.id} check={check} onInspect={onInspect} />
          ))}
      </ul>
      {data.eventTypes.length > 0 && (
        <>
          <h3 className="mt-2 text-sm font-semibold">{t('types.title')}</h3>
          <p className="text-sm text-muted-foreground">{t('types.help')}</p>
          <ul className="divide-y rounded-lg border text-sm">
            {data.eventTypes.map((type) => (
              <li key={type.type} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span className="font-mono text-xs">{type.type}</span>
                <span className="flex items-center gap-2 text-muted-foreground">
                  {!type.handled && <Badge>{t('types.unused')}</Badge>}
                  {t('types.count', { count: type.count })} · {moment(type.lastAt, { time: true })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function CheckRow({
  check,
  onInspect,
}: {
  check: DiagnosticCheck;
  onInspect: (organizationId: string) => void;
}) {
  const t = useTranslations('platform.billing.diagnostics');
  return (
    <li className="flex flex-col gap-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{check.title}</span>
        <Badge variant={SEVERITY_VARIANT[check.severity]}>{t(`severity.${check.severity}`)}</Badge>
      </div>
      <span className="text-muted-foreground">{check.detail}</span>
      {check.hint && check.severity !== 'ok' && <span className="text-sm">→ {check.hint}</span>}
      {check.organizations && (
        <div className="flex flex-wrap gap-2 pt-1">
          {check.organizations.map((organization) => (
            <Button
              key={organization.id}
              size="sm"
              variant="outline"
              onClick={() => onInspect(organization.id)}
            >
              {t('inspect', { name: organization.name })}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

function SubscriptionsTable({
  items,
  inspected,
  onInspect,
}: {
  items: {
    organizationId: string;
    name: string;
    status: string;
    amount: number;
    paidPeriods: number;
    paidThrough: string | null;
    createdAt: string;
  }[];
  inspected: string | null;
  onInspect: (organizationId: string) => void;
}) {
  const t = useTranslations('platform.billing.diagnostics.subscriptions');
  const moment = useMoment();
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {items.map((item) => (
        <li
          key={`${item.organizationId}-${item.createdAt}`}
          className="flex flex-wrap items-center justify-between gap-2 p-3"
        >
          <div className="flex flex-col">
            <span className="font-medium">{item.name}</span>
            <span className="text-xs text-muted-foreground">
              {t(`status.${item.status}` as 'status.active')} · {formatPesos(item.amount)} ·{' '}
              {t('periods', { count: item.paidPeriods })}
              {item.paidThrough && ` · ${t('paidThrough', { date: moment(item.paidThrough) })}`}
            </span>
          </div>
          <Button
            size="sm"
            variant={inspected === item.organizationId ? 'default' : 'outline'}
            onClick={() => onInspect(item.organizationId)}
          >
            {t('inspect')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Pair({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all">{value === null || value === undefined ? '—' : value}</dd>
    </>
  );
}

/** One Organization, BillingSoft's records beside what HandyPay says now, and where they differ. */
function Inspection({ data, onClose }: { data: OrganizationDiagnostic; onClose: () => void }) {
  const t = useTranslations('platform.billing.diagnostics.inspection');
  const moment = useMoment();
  const { billingsoft, handypay } = data;
  const when = (iso: string | null | undefined) => (iso ? moment(iso, { time: true }) : null);
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{data.organization.name}</h3>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('close')}
        </Button>
      </div>
      <p className="text-muted-foreground">
        {t('plan')}: {data.organization.plan} · {t('environment')}: {data.organization.environment}{' '}
        · {t('access')}: {data.organization.access}
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
          <h4 className="font-medium">BillingSoft</h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <Pair label={t('mandate')} value={billingsoft.mandate?.status} />
            <Pair
              label={t('amount')}
              value={billingsoft.mandate ? formatPesos(billingsoft.mandate.amount) : null}
            />
            <Pair label={t('subscription')} value={billingsoft.mandate?.subscriptionId} />
            <Pair label={t('periodsPaid')} value={billingsoft.mandate?.paidPeriods} />
            <Pair label={t('paidThrough')} value={when(billingsoft.term?.paidThrough)} />
            <Pair label={t('canceledAt')} value={when(billingsoft.term?.canceledAt)} />
            <Pair label={t('trialEnds')} value={when(billingsoft.trialEndsAt)} />
            <Pair label={t('packBalance')} value={billingsoft.packBalance} />
          </dl>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
          <h4 className="font-medium">HandyPay</h4>
          {!handypay.asked && <p className="text-muted-foreground">{t('notAsked')}</p>}
          {handypay.error && <p className="text-destructive">{handypay.error}</p>}
          {handypay.subscription && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <Pair label={t('status')} value={handypay.subscription.status} />
              <Pair
                label={t('amount')}
                value={
                  handypay.subscription.amount === null
                    ? null
                    : formatPesos(handypay.subscription.amount)
                }
              />
              <Pair label={t('interval')} value={handypay.subscription.interval} />
              <Pair label={t('renewsOn')} value={when(handypay.subscription.currentPeriodEnd)} />
              <Pair
                label={t('cancelAtEnd')}
                value={handypay.subscription.cancelAtPeriodEnd ? t('yes') : t('no')}
              />
            </dl>
          )}
        </div>
      </div>

      <ul className="divide-y rounded-lg border bg-card">
        {data.findings.map((finding) => (
          <li key={finding.id} className="flex flex-col gap-1 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{finding.title}</span>
              <Badge variant={SEVERITY_VARIANT[finding.severity]}>
                {t(`severity.${finding.severity}`)}
              </Badge>
            </div>
            <span className="text-muted-foreground">{finding.detail}</span>
            {finding.hint && finding.severity !== 'ok' && <span>→ {finding.hint}</span>}
          </li>
        ))}
      </ul>

      {billingsoft.charges.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="font-medium">{t('charges')}</h4>
          <ul className="divide-y rounded-lg border bg-card">
            {billingsoft.charges.map((charge) => (
              <li key={charge.number} className="flex flex-col gap-0.5 p-3">
                <span>
                  {charge.number} · {t(`kind.${charge.kind}` as 'kind.pack')} ·{' '}
                  {formatPesos(charge.total)} · {charge.status}
                </span>
                <span className="text-xs text-muted-foreground">
                  {charge.payment
                    ? `${t('payment')}: ${charge.payment.status} · ${charge.payment.paymentRef ?? '—'} · ${
                        charge.payment.ecf ?? charge.payment.ecfError ?? t('noEcf')
                      }`
                    : t('noPayment')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {data.events.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="font-medium">{t('events')}</h4>
          <ul className="divide-y rounded-lg border bg-card">
            {data.events.map((event) => (
              <EventRow key={event.id} event={event} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const STATUS_VARIANT = {
  received: 'warning',
  processed: 'success',
  ignored: 'neutral',
  unmatched: 'destructive',
  failed: 'destructive',
} as const satisfies Record<EventLogItem['status'], string>;

function useEventLog(filter: { status: string; type: string }) {
  const query = useInfiniteQuery({
    queryKey: [...KEY, 'log', filter],
    queryFn: ({ pageParam }) =>
      platformApi.collectionEventLog({
        status: filter.status,
        type: filter.type,
        before: pageParam,
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.receivedAt : undefined),
  });
  return {
    ...query,
    items: query.data?.pages.flatMap((page) => page.items) ?? [],
    types: query.data?.pages[0]?.types ?? [],
  };
}

type EventLogState = ReturnType<typeof useEventLog>;

function EventLog({
  log: shown,
  status,
  type,
  onStatus,
  onType,
}: {
  log: EventLogState;
  status: string;
  type: string;
  onStatus: (value: string) => void;
  onType: (value: string) => void;
}) {
  const t = useTranslations('platform.billing.diagnostics.events');
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 text-sm">
          {t('filterStatus')}
          <select
            className="h-9 rounded-md border bg-background px-2"
            value={status}
            onChange={(event) => onStatus(event.target.value)}
          >
            <option value="">{t('all')}</option>
            {(['received', 'processed', 'ignored', 'unmatched', 'failed'] as const).map((value) => (
              <option key={value} value={value}>
                {t(`status.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t('filterType')}
          <select
            className="h-9 rounded-md border bg-background px-2"
            value={type}
            onChange={(event) => onType(event.target.value)}
          >
            <option value="">{t('all')}</option>
            {shown.types.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      </div>
      {shown.isError && <FormError error={shown.error} />}
      {shown.isPending && (
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      )}
      {!shown.isPending && shown.items.length === 0 && <p className="text-sm">{t('empty')}</p>}
      {shown.items.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {shown.items.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ul>
      )}
      {shown.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => void shown.fetchNextPage()}
          disabled={shown.isFetchingNextPage}
        >
          {shown.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />}
          {t('more')}
        </Button>
      )}
    </div>
  );
}

/** One delivery: what it said, what BillingSoft made of it, and the values behind it on demand. */
function EventRow({ event }: { event: EventLogItem }) {
  const t = useTranslations('platform.billing.diagnostics.events');
  const moment = useMoment();
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-xs">{event.type}</span>
        <Badge variant={STATUS_VARIANT[event.status]}>{t(`status.${event.status}`)}</Badge>
      </div>
      <span>{event.summary}</span>
      {event.problem && <span className="text-destructive">{event.problem}</span>}
      {(event.organization || event.result) && (
        <span className="text-xs text-muted-foreground">
          {event.organization?.name}
          {event.result?.charge && ` · ${event.result.charge}`}
          {event.result?.paymentStatus && ` · ${t('payment')} ${event.result.paymentStatus}`}
          {event.result?.ecf && ` · ${event.result.ecf}`}
          {event.result?.ecfError && ` · ${event.result.ecfError}`}
        </span>
      )}
      <span className="text-xs text-muted-foreground">
        {moment(event.receivedAt, { time: true })} · {event.eventId} ·{' '}
        {t('attempts', { count: event.attempts })}
      </span>
      <button
        type="button"
        className="flex w-fit items-center gap-1 text-xs text-primary-deep underline-offset-2 hover:underline"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <ChevronDown className="size-3" aria-hidden />
        ) : (
          <ChevronRight className="size-3" aria-hidden />
        )}
        {t('details')}
      </button>
      {open && (
        <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-3 text-xs">
          <p className="font-medium">{t('facts')}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono">
            {Object.entries(event.facts).map(([key, value]) => (
              <Pair key={key} label={key} value={value === null ? 'null' : String(value)} />
            ))}
          </dl>
          <p className="font-medium">{t('shape')}</p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono">
            {event.shape.join('\n')}
          </pre>
        </div>
      )}
    </li>
  );
}
