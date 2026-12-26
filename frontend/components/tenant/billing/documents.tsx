'use client';

import {
  DOCUMENT_STATUSES,
  documentFiltersSchema,
  ECF_TYPES,
  formatAmount,
  isModifiable,
  type BuyerApprovalSummary,
  type DocumentDetail as Detail,
  type DocumentFilters,
  type DocumentStatus,
  type EcfType,
} from '@billingsoft/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Download,
  FileMinus,
  FilePlus,
  FileText,
  Loader2,
  Plus,
  Search,
  Send,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { Pager } from '@/components/shell/pager';
import { CustomerPicker } from '@/components/tenant/billing/customer-picker';
import { DocumentStatusBadge } from '@/components/tenant/billing/document-status-badge';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Can } from '@/components/tenant/can';
import { Button } from '@/components/ui/button';
import { api, documentEventsUrl, documentFileUrl, documentsExportUrl } from '@/lib/api';
import { DOCUMENTS_PATH } from '@/lib/tenant-routes';
import { useCalendarDate, useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';
import { cn } from '@/lib/utils';

export const DOCUMENTS_QUERY_KEY = ['documents'] as const;

/**
 * Keeps the documents on screen current: the API tells the browser each time a document changes
 * status (DGII's verdicts arrive while a page is open), and what depends on documents is read again.
 * After a dropped connection the changes missed meanwhile are read again too. `enabled` is false
 * for a user who may not see documents.
 */
export function useDocumentEvents(enabled = true) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const refresh = () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: DOCUMENTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    const source = new EventSource(documentEventsUrl);
    let connected = false;
    source.onopen = () => {
      if (connected) void refresh();
      connected = true;
    };
    source.onmessage = () => void refresh();
    return () => source.close();
  }, [enabled, queryClient]);
}

/** The filters a list starts with, and returns to: every document. */
const NO_FILTERS: DocumentFilters = {};

/**
 * The Organization's documents, newest first, a page at a time: filtered by type, status, customer
 * and issue date, searched by e-NCF, and exported (CSV) exactly as filtered.
 */
export function DocumentsList() {
  const t = useTranslations('tenant.documents');
  const tTypes = useTranslations('ecf.types');
  const tStatuses = useTranslations('ecf.statuses');
  const calendarDate = useCalendarDate();
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<DocumentFilters>(NO_FILTERS);
  const [search, setSearch] = useState('');
  // Checked here with the API's own schema: a filter it would refuse is named, not sent.
  const parsed = documentFiltersSchema.safeParse(filters);
  const filterErrors = parsed.success
    ? {}
    : Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message]));
  const documents = useQuery({
    queryKey: [...DOCUMENTS_QUERY_KEY, 'page', { page, ...filters }],
    queryFn: () => api.documents(page, parsed.data!),
    placeholderData: keepPreviousData,
    enabled: parsed.success,
  });
  useDocumentEvents();

  /** Applies `changes` to the filters, from the first page. */
  function filter(changes: DocumentFilters) {
    setPage(1);
    setFilters({ ...filters, ...changes });
  }

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    filter({ q: search.trim() || undefined });
  }

  function clearFilters() {
    setPage(1);
    setFilters(NO_FILTERS);
    setSearch('');
  }

  const filtering = Object.values(filters).some(Boolean);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        action={
          <div className="flex flex-wrap gap-2">
            {parsed.success && (
              <Button asChild variant="outline" className="h-11">
                <a href={documentsExportUrl(parsed.data)} download>
                  <Download aria-hidden />
                  {t('export')}
                </a>
              </Button>
            )}
            <Can permission="billing.invoices.manage">
              <Button asChild className="h-11">
                <Link href={`${DOCUMENTS_PATH}/nuevo`}>
                  <Plus aria-hidden />
                  {t('new')}
                </Link>
              </Button>
            </Can>
          </div>
        }
      />
      <form
        onSubmit={onSearch}
        role="search"
        aria-label={t('filters')}
        className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2 lg:grid-cols-3"
      >
        <SelectField
          label={t('type')}
          value={filters.type ?? ''}
          onChange={(event) => filter({ type: (event.target.value || undefined) as EcfType })}
          options={[
            { value: '', label: t('allTypes') },
            ...ECF_TYPES.map((value) => ({ value, label: tTypes(value) })),
          ]}
        />
        <SelectField
          label={t('status')}
          value={filters.status ?? ''}
          onChange={(event) =>
            filter({ status: (event.target.value || undefined) as DocumentStatus })
          }
          options={[
            { value: '', label: t('allStatuses') },
            ...DOCUMENT_STATUSES.map((value) => ({ value, label: tStatuses(value) })),
          ]}
        />
        <FormField
          label={t('from')}
          type="date"
          value={filters.from ?? ''}
          onChange={(event) => filter({ from: event.target.value || undefined })}
          error={filterErrors.from}
        />
        <FormField
          label={t('to')}
          type="date"
          value={filters.to ?? ''}
          onChange={(event) => filter({ to: event.target.value || undefined })}
          error={filterErrors.to}
        />
        <div className="sm:col-span-2 lg:col-span-1 lg:row-span-2">
          <CustomerPicker
            label={t('customer')}
            noneLabel={t('allCustomers')}
            value={filters.customerId ?? ''}
            onChange={(customerId) => filter({ customerId: customerId || undefined })}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
          <div className="min-w-0 flex-1">
            <FormField
              label={t('search')}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              maxLength={13}
              error={filterErrors.q}
            />
          </div>
          <Button type="submit" variant="outline" className="h-11">
            <Search aria-hidden />
            {t('searchAction')}
          </Button>
          {filtering && (
            <Button type="button" variant="ghost" className="h-11" onClick={clearFilters}>
              {t('clearFilters')}
            </Button>
          )}
        </div>
      </form>
      {!documents.data && <QueryStatus isPending={documents.isLoading} error={documents.error} />}
      {documents.data?.total === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">
          {filtering ? t('noMatches') : t('empty')}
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
                  {t('issuedOn')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('customer')}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t('total')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('status')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {documents.data.documents.map((document) => (
                <tr key={document.id}>
                  <td className="px-4 py-3">
                    <Link
                      href={`${DOCUMENTS_PATH}/${document.id}`}
                      className="font-medium text-primary-deep tabular-nums underline-offset-4 hover:underline"
                    >
                      {document.encf}
                    </Link>
                    {document.referencedNcf && (
                      <span className="block text-muted-foreground tabular-nums">
                        {t('modifies', { encf: document.referencedNcf })}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">{tTypes(document.type)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{calendarDate(document.issuedOn)}</td>
                  <td className="px-4 py-3">{document.buyerName}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatAmount(document.total)}
                  </td>
                  <td className="px-4 py-3">
                    <DocumentStatusBadge status={document.status} />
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

/** One document: where it stands with DGII, its printed representation and its XML. */
export function DocumentDetail({ id }: { id: string }) {
  const t = useTranslations('tenant.document');
  const document = useQuery({
    queryKey: [...DOCUMENTS_QUERY_KEY, id],
    queryFn: () => api.document(id),
  });
  useDocumentEvents();

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link
        href={DOCUMENTS_PATH}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('backToList')}
      </Link>
      {document.data ? (
        <DocumentView document={document.data.document} />
      ) : (
        <QueryStatus isPending={document.isPending} error={document.error} />
      )}
    </div>
  );
}

function DocumentView({ document }: { document: Detail }) {
  const t = useTranslations('tenant.document');
  const tTypes = useTranslations('ecf.types');
  const tRoutes = useTranslations('tenant.document.routes');
  const tContingency = useTranslations('contingency');
  const tStatuses = useTranslations('ecf.statuses');
  const moment = useMoment();
  const calendarDate = useCalendarDate();
  const queryClient = useQueryClient();
  const modifiable = isModifiable(document.status);
  const send = useSubmit(async () => {
    queryClient.setQueryData(
      [...DOCUMENTS_QUERY_KEY, document.id],
      await api.submitDocument(document.id),
    );
    await queryClient.invalidateQueries({ queryKey: [...DOCUMENTS_QUERY_KEY, 'page'] });
  });

  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{tTypes(document.type)}</p>
        <h1 className="text-2xl font-semibold tracking-tight tabular-nums">{document.encf}</h1>
        <DocumentStatusBadge status={document.status} />
        {document.contingency && (
          <p className="text-sm text-warning">{tContingency('documentNote')}</p>
        )}
        {document.referencedNcf && (
          <p className="text-sm">
            {t.rich('modifies', {
              encf: document.referencedNcf,
              link: (chunks) =>
                document.referencedDocumentId ? (
                  <Link
                    href={`${DOCUMENTS_PATH}/${document.referencedDocumentId}`}
                    className="font-medium text-primary-deep tabular-nums underline-offset-4 hover:underline"
                  >
                    {chunks}
                  </Link>
                ) : (
                  <span className="tabular-nums">{chunks}</span>
                ),
            })}
          </p>
        )}
      </div>

      <dl className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2">
        <div>
          <dt className="text-sm text-muted-foreground">{t('customer')}</dt>
          <dd>
            {document.buyerName}
            {document.buyerRnc && (
              <span className="block text-sm text-muted-foreground tabular-nums">
                RNC {document.buyerRnc}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t('issuedOn')}</dt>
          <dd>{calendarDate(document.issuedOn)}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t('total')}</dt>
          <dd className="text-lg font-semibold tabular-nums">DOP {formatAmount(document.total)}</dd>
          {document.otherCurrency && (
            <dd className="text-sm text-muted-foreground tabular-nums">
              {t('otherCurrency', {
                code: document.otherCurrency.code,
                total: formatAmount(document.otherCurrency.totals.total),
                rate: document.otherCurrency.rate,
              })}
            </dd>
          )}
          {document.totals.legalTip && (
            <dd className="text-sm text-muted-foreground tabular-nums">
              {t('includesLegalTip', { amount: formatAmount(document.totals.legalTip) })}
            </dd>
          )}
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t('securityCode')}</dt>
          <dd className="font-mono">{document.securityCode}</dd>
        </div>
        {modifiable && (
          <div>
            <dt className="text-sm text-muted-foreground">{t('creditable')}</dt>
            <dd className="tabular-nums">DOP {formatAmount(document.creditable)}</dd>
          </div>
        )}
      </dl>

      <div className="flex flex-wrap gap-2">
        <Button asChild className="h-11">
          <a href={documentFileUrl(document.id, 'pdf')} target="_blank" rel="noopener">
            <FileText aria-hidden />
            {t('printed')}
          </a>
        </Button>
        <Button asChild variant="outline" className="h-11">
          <a href={documentFileUrl(document.id, 'xml')} download={document.fileName}>
            <Download aria-hidden />
            {t('xml')}
          </a>
        </Button>
        {modifiable && (
          <Can permission="billing.invoices.manage">
            <Button asChild variant="outline" className="h-11">
              <Link href={`${DOCUMENTS_PATH}/${document.id}/nota?tipo=34`}>
                <FileMinus aria-hidden />
                {t('creditNote')}
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-11">
              <Link href={`${DOCUMENTS_PATH}/${document.id}/nota?tipo=33`}>
                <FilePlus aria-hidden />
                {t('debitNote')}
              </Link>
            </Button>
          </Can>
        )}
      </div>

      {document.status === 'signed' && (
        <section className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/5 p-6">
          <p className="text-sm">{t('unsent')}</p>
          <Can permission="billing.invoices.manage">
            <Button
              className="h-11 self-start"
              disabled={send.pending}
              onClick={() => void send.submit()}
            >
              {send.pending ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <Send aria-hidden />
              )}
              {send.pending ? t('sending') : t('send')}
            </Button>
          </Can>
          <FormError error={send.error} />
        </section>
      )}
      {document.status === 'in_process' && (
        <p className="text-sm text-muted-foreground" role="status">
          {t('inProcess')}
        </p>
      )}

      {document.buyerApproval && <BuyerApproval approval={document.buyerApproval} />}

      {document.notes.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold">{t('notes')}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {document.notes.map((note) => (
              <li key={note.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-4 text-sm">
                <Link
                  href={`${DOCUMENTS_PATH}/${note.id}`}
                  className="font-medium text-primary-deep tabular-nums underline-offset-4 hover:underline"
                >
                  {note.encf}
                </Link>
                <span>{tTypes(note.type)}</span>
                <span className="text-muted-foreground">{calendarDate(note.issuedOn)}</span>
                <span className="tabular-nums">DOP {formatAmount(note.total)}</span>
                <DocumentStatusBadge status={note.status} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {document.submissions.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold">{t('submissions')}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {document.submissions.map((submission) => (
              <li key={submission.submittedAt} className="flex flex-col gap-1 p-4 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{tRoutes(submission.route)}</span>
                  <span className="text-muted-foreground">· {tStatuses(submission.status)}</span>
                </span>
                <span className="text-muted-foreground">
                  {t('submittedAt', {
                    date: moment(submission.submittedAt, { time: true }),
                  })}
                </span>
                {submission.trackId && (
                  <code className="text-xs text-muted-foreground">
                    {t('trackId', { trackId: submission.trackId })}
                  </code>
                )}
                {submission.messages.map((message, index) => (
                  <span key={index}>
                    {message.code && <code className="mr-1 text-xs">{message.code}</code>}
                    {message.message}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The buyer's commercial approval or rejection of the document (implementation plan 7.1). */
function BuyerApproval({ approval }: { approval: BuyerApprovalSummary }) {
  const t = useTranslations('tenant.document');
  const rejected = approval.decision === 'rejected';
  return (
    <section
      aria-labelledby="buyer-approval"
      className={cn(
        'flex flex-col gap-2 rounded-xl border p-6 text-sm',
        rejected ? 'border-destructive/40 bg-destructive/5' : 'bg-card',
      )}
    >
      <h2 id="buyer-approval" className="font-semibold">
        {t('buyerApprovalTitle')}
      </h2>
      <p>{rejected ? t('buyerRejected') : t('buyerApproved')}</p>
      {approval.reason && <p>{t('buyerReason', { reason: approval.reason })}</p>}
      <p className="text-muted-foreground">{t('buyerDecidedAt', { date: approval.decidedAt })}</p>
    </section>
  );
}
