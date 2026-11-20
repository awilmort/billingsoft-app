'use client';

import {
  decideRequestSchema,
  formatAmount,
  RECEIVED_FILTERS,
  type ApprovalDecision,
  type Delivery,
  type DeliveryStatus,
  type ReceivedDocumentDetail as Detail,
  type ReceivedFilter,
} from '@billingsoft/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, FileText, Loader2, RotateCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField, TextAreaField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { Pager } from '@/components/shell/pager';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Can } from '@/components/tenant/can';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, receivedFileUrl } from '@/lib/api';
import { RECEIVED_PATH } from '@/lib/tenant-routes';
import { useCalendarDate, useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

const RECEIVED_QUERY_KEY = ['received'] as const;

const DECISION_BADGES = {
  undecided: 'warning',
  approved: 'success',
  rejected: 'destructive',
} as const;

const DELIVERY_BADGES: Record<DeliveryStatus, 'neutral' | 'success' | 'warning' | 'destructive'> = {
  pending: 'neutral',
  delivered: 'success',
  refused: 'destructive',
  failed: 'destructive',
};

/** A document's decision, in words: approved, rejected, or still to be decided. */
function DecisionBadge({ decision }: { decision: ApprovalDecision | null }) {
  const t = useTranslations('tenant.received.decisions');
  const state = decision ?? 'undecided';
  return <Badge variant={DECISION_BADGES[state]}>{t(state)}</Badge>;
}

/**
 * The documents other issuers sent the Organization (implementation plan 7.2), newest first, a
 * page at a time: filtered by decision, searched by issuer or e-NCF.
 */
export function ReceivedList() {
  const t = useTranslations('tenant.received');
  const tTypes = useTranslations('ecf.types');
  const calendarDate = useCalendarDate();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<ReceivedFilter | undefined>();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const documents = useQuery({
    queryKey: [...RECEIVED_QUERY_KEY, 'list', { page, filter, q }],
    queryFn: () => api.receivedDocuments({ page, filter, q: q || undefined }),
    placeholderData: keepPreviousData,
  });

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQ(search.trim());
  }

  const searching = !!filter || !!q;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      <form onSubmit={onSearch} className="flex flex-wrap items-end gap-3" role="search">
        <div className="w-full sm:w-48">
          <SelectField
            label={t('filter')}
            value={filter ?? 'all'}
            onChange={(event) => {
              setPage(1);
              setFilter(
                event.target.value === 'all' ? undefined : (event.target.value as ReceivedFilter),
              );
            }}
            options={[
              { value: 'all', label: t('filters.all') },
              ...RECEIVED_FILTERS.map((value) => ({ value, label: t(`filters.${value}`) })),
            ]}
          />
        </div>
        <div className="min-w-0 flex-1">
          <FormField
            label={t('search')}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={100}
          />
        </div>
        <Button type="submit" variant="outline" className="h-11">
          <Search aria-hidden />
          {t('searchAction')}
        </Button>
      </form>
      {!documents.data && <QueryStatus isPending={documents.isPending} error={documents.error} />}
      {documents.data?.total === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">
          {searching ? t('noMatches') : t('empty')}
        </p>
      )}
      {!!documents.data?.documents.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('encf')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('type')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('issuer')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('issuedOn')}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t('total')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('decision')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {documents.data.documents.map((document) => (
                <tr key={document.id}>
                  <td className="px-4 py-3">
                    <Link
                      href={`${RECEIVED_PATH}/${document.id}`}
                      className="font-medium text-primary-deep tabular-nums underline-offset-4 hover:underline"
                    >
                      {document.encf}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{tTypes(document.type)}</td>
                  <td className="px-4 py-3">
                    {document.issuerName}
                    <span className="block text-muted-foreground tabular-nums">
                      RNC {document.issuerRnc}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{calendarDate(document.issuedOn)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatAmount(document.total)}
                  </td>
                  <td className="px-4 py-3">
                    <DecisionBadge decision={document.decision} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {documents.data && (
        <Pager
          page={page}
          pageSize={documents.data.pageSize}
          total={documents.data.total}
          onPage={setPage}
        />
      )}
    </div>
  );
}

/** One received document: what it says, its files, and the Organization's commercial approval. */
export function ReceivedDetail({ id }: { id: string }) {
  const t = useTranslations('tenant.received');
  const document = useQuery({
    queryKey: [...RECEIVED_QUERY_KEY, id],
    queryFn: () => api.receivedDocument(id),
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link
        href={RECEIVED_PATH}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('backToList')}
      </Link>
      {document.data ? (
        <ReceivedView document={document.data.document} />
      ) : (
        <QueryStatus isPending={document.isPending} error={document.error} />
      )}
    </div>
  );
}

function ReceivedView({ document }: { document: Detail }) {
  const t = useTranslations('tenant.received');
  const tTypes = useTranslations('ecf.types');
  const moment = useMoment();
  const calendarDate = useCalendarDate();
  const facts: [string, string][] = [
    [t('issuer'), `${document.issuerName}\nRNC ${document.issuerRnc}`],
    [t('issuedOn'), calendarDate(document.issuedOn)],
    [t('receivedAt'), moment(document.receivedAt, { time: true })],
    [t('total'), `DOP ${formatAmount(document.total)}`],
    ...(document.itbisTotal
      ? ([[t('itbis'), `DOP ${formatAmount(document.itbisTotal)}`]] as [string, string][])
      : []),
    ...(document.referencedNcf
      ? ([[t('referencedNcf'), document.referencedNcf]] as [string, string][])
      : []),
    [t('securityCode'), document.securityCode],
  ];

  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{tTypes(document.type)}</p>
        <h1 className="text-2xl font-semibold tracking-tight tabular-nums">{document.encf}</h1>
        <DecisionBadge decision={document.decision} />
      </div>

      <dl className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-line tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap gap-2">
        <Button asChild className="h-11">
          <a href={receivedFileUrl(document.id, 'pdf')} target="_blank" rel="noopener">
            <FileText aria-hidden />
            {t('printed')}
          </a>
        </Button>
        <Button asChild variant="outline" className="h-11">
          <a href={receivedFileUrl(document.id, 'xml')} download={document.fileName}>
            <Download aria-hidden />
            {t('xml')}
          </a>
        </Button>
        <Button asChild variant="outline" className="h-11">
          <a href={receivedFileUrl(document.id, 'acknowledgment')} download>
            <Download aria-hidden />
            {t('acknowledgment')}
          </a>
        </Button>
      </div>

      {document.approval ? (
        <DecisionRecord document={document} />
      ) : (
        <Can permission="billing.received.decide">
          <DecisionForm id={document.id} />
        </Can>
      )}
    </>
  );
}

/** Approving, or rejecting with a reason, a document not decided on yet. */
function DecisionForm({ id }: { id: string }) {
  const t = useTranslations('tenant.received');
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState<ApprovalDecision>('approved');
  const [reason, setReason] = useState('');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    decideRequestSchema,
    async (request) => {
      const answer = await api.decide(id, request);
      queryClient.setQueryData([...RECEIVED_QUERY_KEY, id], answer);
      await queryClient.invalidateQueries({ queryKey: [...RECEIVED_QUERY_KEY, 'list'] });
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit(decision === 'approved' ? { decision } : { decision, reason });
  }

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
      noValidate
    >
      <h2 className="font-semibold">{t('decideTitle')}</h2>
      <p className="text-sm text-muted-foreground">{t('decideHint')}</p>
      <fieldset className="flex flex-wrap gap-6">
        <legend className="sr-only">{t('decideTitle')}</legend>
        {(['approved', 'rejected'] as const).map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm font-medium">
            <input
              type="radio"
              name="decision"
              className="size-4"
              checked={decision === value}
              onChange={() => setDecision(value)}
            />
            {value === 'approved' ? t('approve') : t('reject')}
          </label>
        ))}
      </fieldset>
      {decision === 'rejected' && (
        <TextAreaField
          label={t('reason')}
          hint={t('reasonHint')}
          rows={3}
          maxLength={250}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={fieldErrors.reason}
          required
        />
      )}
      <Button
        type="submit"
        variant={decision === 'rejected' ? 'destructive' : 'default'}
        className="h-11 self-start"
        disabled={pending}
      >
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('deciding') : decision === 'approved' ? t('submitApprove') : t('submitReject')}
      </Button>
      <FormError error={error} />
    </form>
  );
}

/** The decision taken, by whom and when, and where it stands with each of its recipients. */
function DecisionRecord({ document }: { document: Detail }) {
  const t = useTranslations('tenant.received');
  const moment = useMoment();
  const approval = document.approval!;
  return (
    <section
      aria-labelledby="decision"
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
    >
      <h2 id="decision" className="font-semibold">
        {t('decideTitle')}
      </h2>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <DecisionBadge decision={approval.decision} />
        {t('decidedBy', {
          date: moment(approval.decidedAt, { time: true }),
          name: approval.decidedBy,
        })}
      </p>
      {approval.reason && (
        <p className="text-sm">{t('rejectedReason', { reason: approval.reason })}</p>
      )}
      <h3 className="text-sm font-semibold">{t('deliveriesTitle')}</h3>
      <ul className="divide-y rounded-lg border">
        {document.deliveries.map((delivery) => (
          <DeliveryItem key={delivery.target} id={document.id} delivery={delivery} />
        ))}
      </ul>
    </section>
  );
}

function DeliveryItem({ id, delivery }: { id: string; delivery: Delivery }) {
  const t = useTranslations('tenant.received');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const retry = useSubmit(async () => {
    queryClient.setQueryData(
      [...RECEIVED_QUERY_KEY, id],
      await api.retryDelivery(id, delivery.target),
    );
  });
  const when = delivery.deliveredAt
    ? t('deliveredAt', { date: moment(delivery.deliveredAt, { time: true }) })
    : delivery.nextAttemptAt
      ? t('nextAttemptAt', { date: moment(delivery.nextAttemptAt, { time: true }) })
      : delivery.lastAttemptAt
        ? t('lastAttemptAt', { date: moment(delivery.lastAttemptAt, { time: true }) })
        : null;

  return (
    <li className="flex flex-col gap-1 p-4 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t(`targets.${delivery.target}`)}</span>
        <Badge variant={DELIVERY_BADGES[delivery.status]}>{t(`statuses.${delivery.status}`)}</Badge>
        <span className="text-muted-foreground">{t('attempts', { count: delivery.attempts })}</span>
      </span>
      {when && <span className="text-muted-foreground">{when}</span>}
      {delivery.messages.map((message, index) => (
        <span key={index}>{message}</span>
      ))}
      {delivery.status === 'failed' && (
        <Can permission="billing.received.decide">
          <Button
            variant="outline"
            className="mt-2 h-10 self-start"
            disabled={retry.pending}
            onClick={() => void retry.submit()}
          >
            {retry.pending ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <RotateCw aria-hidden />
            )}
            {t('retry')}
          </Button>
          <FormError error={retry.error} />
        </Can>
      )}
    </li>
  );
}
