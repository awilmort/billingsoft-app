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
import { BILLING_QUERY_KEY, Pager } from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';

const SEVERITY_VARIANT = {
  ok: 'success',
  info: 'neutral',
  warn: 'warning',
  fail: 'destructive',
} as const satisfies Record<DiagnosticSeverity, string>;

/** How many Organizations a check names up front; the rest are one click away. */
const CHECK_ORGANIZATIONS_SHOWN = 5;
const SUBSCRIPTIONS_PAGE_SIZE = 15;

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
  const [view, setView] = useState<'checks' | 'subscriptions' | 'events'>('checks');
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

  const problems = diagnostics.data?.checks.filter(
    (check) => check.severity === 'fail' || check.severity === 'warn',
  ).length;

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

      {/* One view at a time: each can be long, and stacked they bury one another. */}
      <div
        role="tablist"
        aria-label={t('views.label')}
        className="flex gap-1 overflow-x-auto border-b"
      >
        {(['checks', 'subscriptions', 'events'] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`diagnostics-view-${key}`}
            aria-selected={view === key}
            aria-controls={`diagnostics-panel-${key}`}
            tabIndex={view === key ? 0 : -1}
            onClick={() => setView(key)}
            className={cn(
              'flex h-11 shrink-0 items-center gap-2 border-b-2 px-4 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              view === key
                ? 'border-primary text-primary-deep'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t(`views.${key}`)}
            {key === 'checks' && !!problems && <Badge variant="destructive">{problems}</Badge>}
            {key === 'subscriptions' && !!subscriptions.data?.items.length && (
              <Badge>{subscriptions.data.items.length}</Badge>
            )}
          </button>
        ))}
      </div>

      {view === 'checks' && (
        <section
          role="tabpanel"
          id="diagnostics-panel-checks"
          aria-labelledby="diagnostics-view-checks"
          className="flex flex-col gap-3 rounded-xl border bg-card p-6"
        >
          <h2 className="font-semibold">{t('checks.title')}</h2>
          {diagnostics.isError && <FormError error={diagnostics.error} />}
          {diagnostics.isPending && (
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          )}
          {diagnostics.data && (
            <Checks data={diagnostics.data} onInspect={(id) => setInspected(id)} />
          )}
        </section>
      )}

      {view === 'subscriptions' && (
        <section
          role="tabpanel"
          id="diagnostics-panel-subscriptions"
          aria-labelledby="diagnostics-view-subscriptions"
          className="flex flex-col gap-3 rounded-xl border bg-card p-6"
        >
          <h2 className="font-semibold">{t('subscriptions.title')}</h2>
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
        </section>
      )}

      {view === 'events' && (
        <section
          role="tabpanel"
          id="diagnostics-panel-events"
          aria-labelledby="diagnostics-view-events"
          className="flex flex-col gap-3 rounded-xl border bg-card p-6"
        >
          <h2 className="font-semibold">{t('events.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('events.help')}</p>
          <EventLog log={log} status={status} type={type} onStatus={setStatus} onType={setType} />
        </section>
      )}

      {/* An inspection opens over the view it was asked from, instead of below a long list. */}
      <Dialog open={!!inspected} onOpenChange={(open) => !open && setInspected(null)}>
        <DialogContent
          title={inspection.data?.organization.name ?? t('inspection.title')}
          closeLabel={t('inspection.close')}
          className="max-h-[88vh] max-w-4xl overflow-y-auto"
        >
          {inspection.isPending && (
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          )}
          {inspection.isError && <FormError error={inspection.error} />}
          {inspection.data && <Inspection data={inspection.data} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

const SEVERITY_ORDER = ['fail', 'warn', 'info', 'ok'] as const;

function Checks({
  data,
  onInspect,
}: {
  data: DiagnosticsResponse;
  onInspect: (organizationId: string) => void;
}) {
  const t = useTranslations('platform.billing.diagnostics');
  const moment = useMoment();
  const [showRest, setShowRest] = useState(false);
  const [showTypes, setShowTypes] = useState(false);
  const count = (severity: DiagnosticSeverity) =>
    data.checks.filter((check) => check.severity === severity).length;
  const sorted = [...data.checks].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  // What needs attention is always in view; what is fine is one click away.
  const attention = sorted.filter(
    (check) => check.severity === 'fail' || check.severity === 'warn',
  );
  const rest = sorted.filter((check) => check.severity !== 'fail' && check.severity !== 'warn');
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t('checks.ranAt', { at: moment(data.generatedAt, { time: true }) })} ·{' '}
        {t('checks.summary', { fail: count('fail'), warn: count('warn'), ok: count('ok') })}
      </p>
      {attention.length === 0 && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm">
          {t('checks.allFine')}
        </p>
      )}
      {attention.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {attention.map((check) => (
            <CheckRow key={check.id} check={check} onInspect={onInspect} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <>
          <Disclosure open={showRest} onToggle={() => setShowRest((value) => !value)}>
            {showRest ? t('checks.hideRest') : t('checks.showRest', { count: rest.length })}
          </Disclosure>
          {showRest && (
            <ul className="divide-y rounded-lg border text-sm">
              {rest.map((check) => (
                <CheckRow key={check.id} check={check} onInspect={onInspect} />
              ))}
            </ul>
          )}
        </>
      )}
      {data.eventTypes.length > 0 && (
        <>
          <Disclosure open={showTypes} onToggle={() => setShowTypes((value) => !value)}>
            {t('types.title')}
          </Disclosure>
          {showTypes && (
            <>
              <p className="text-sm text-muted-foreground">{t('types.help')}</p>
              <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border text-sm">
                {data.eventTypes.map((type) => (
                  <li
                    key={type.type}
                    className="flex flex-wrap items-center justify-between gap-2 p-3"
                  >
                    <span className="font-mono text-xs">{type.type}</span>
                    <span className="flex items-center gap-2 text-muted-foreground">
                      {!type.handled && <Badge>{t('types.unused')}</Badge>}
                      {t('types.count', { count: type.count })} ·{' '}
                      {moment(type.lastAt, { time: true })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

/** A heading that opens and closes what it names. */
function Disclosure({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="flex w-fit items-center gap-1 text-sm font-medium text-primary-deep underline-offset-2 hover:underline"
      aria-expanded={open}
      onClick={onToggle}
    >
      {open ? (
        <ChevronDown className="size-4" aria-hidden />
      ) : (
        <ChevronRight className="size-4" aria-hidden />
      )}
      {children}
    </button>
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
  const [all, setAll] = useState(false);
  const organizations = check.organizations ?? [];
  const shown = all ? organizations : organizations.slice(0, CHECK_ORGANIZATIONS_SHOWN);
  return (
    <li className="flex flex-col gap-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{check.title}</span>
        <Badge variant={SEVERITY_VARIANT[check.severity]}>{t(`severity.${check.severity}`)}</Badge>
      </div>
      <span className="text-muted-foreground">{check.detail}</span>
      {check.hint && check.severity !== 'ok' && <span className="text-sm">→ {check.hint}</span>}
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {shown.map((organization) => (
            <Button
              key={organization.id}
              size="sm"
              variant="outline"
              onClick={() => onInspect(organization.id)}
            >
              {t('inspect', { name: organization.name })}
            </Button>
          ))}
          {organizations.length > shown.length && (
            <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
              {t('moreOrganizations', { count: organizations.length - shown.length })}
            </Button>
          )}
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
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const query = search.trim().toLowerCase();
  const matching = items.filter(
    (item) =>
      (!status || item.status === status) && (!query || item.name.toLowerCase().includes(query)),
  );
  const shown = matching.slice(
    (page - 1) * SUBSCRIPTIONS_PAGE_SIZE,
    page * SUBSCRIPTIONS_PAGE_SIZE,
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 text-sm">
          {t('search')}
          <input
            type="search"
            className="h-9 rounded-md border bg-background px-2"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t('filterStatus')}
          <select
            className="h-9 rounded-md border bg-background px-2"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
          >
            <option value="">{t('all')}</option>
            {(['pending', 'active', 'past_due', 'canceled'] as const).map((value) => (
              <option key={value} value={value}>
                {t(`status.${value}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {matching.length === 0 && <p className="text-sm">{t('noMatch')}</p>}
      {shown.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {shown.map((item) => (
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
      )}
      <Pager
        page={page}
        pageSize={SUBSCRIPTIONS_PAGE_SIZE}
        total={matching.length}
        onPage={setPage}
      />
    </div>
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
function Inspection({ data }: { data: OrganizationDiagnostic }) {
  const t = useTranslations('platform.billing.diagnostics.inspection');
  const moment = useMoment();
  const { billingsoft, handypay } = data;
  const when = (iso: string | null | undefined) => (iso ? moment(iso, { time: true }) : null);
  return (
    <div className="flex flex-col gap-4 text-sm">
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
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const items = query
    ? shown.items.filter((event) =>
        [
          event.type,
          event.eventId,
          event.summary,
          event.problem ?? '',
          event.organization?.name ?? '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(query),
      )
    : shown.items;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 text-sm">
          {t('search')}
          <input
            type="search"
            className="h-9 rounded-md border bg-background px-2"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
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
      {!shown.isPending && items.length === 0 && <p className="text-sm">{t('empty')}</p>}
      {items.length > 0 && (
        // Scrolls inside itself, so the filters stay in sight however many events there are.
        <ul className="max-h-[65vh] divide-y overflow-y-auto rounded-lg border text-sm">
          {items.map((event) => (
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
