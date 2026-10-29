'use client';

import { formatAmount, type Dashboard, type SequenceHealth } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { DocumentStatusBadge } from '@/components/tenant/billing/document-status-badge';
import { useDocumentEvents } from '@/components/tenant/billing/documents';
import { ContingencyDeadline } from '@/components/tenant/contingency/contingency-deadline';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import {
  CERTIFICATE_PATH,
  CONTINGENCY_PATH,
  DOCUMENTS_PATH,
  RECEIVED_PATH,
  SEQUENCES_PATH,
} from '@/lib/tenant-routes';
import { useCalendarDate } from '@/lib/use-moment';

const HEALTH_BADGES: Record<SequenceHealth, 'success' | 'warning' | 'destructive'> = {
  ok: 'success',
  low: 'warning',
  none: 'destructive',
};

type DocumentRows = NonNullable<Dashboard['documents']>['recent'];

function DocumentRowsList({ documents }: { documents: DocumentRows }) {
  const tTypes = useTranslations('ecf.types');
  const calendarDate = useCalendarDate();
  return (
    <ul className="divide-y text-sm">
      {documents.map((document) => (
        <li key={document.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
          <Link
            href={`${DOCUMENTS_PATH}/${document.id}`}
            className="font-medium text-primary-deep tabular-nums underline-offset-4 hover:underline"
          >
            {document.encf}
          </Link>
          <span className="text-muted-foreground">{tTypes(document.type)}</span>
          <span className="text-muted-foreground">{calendarDate(document.issuedOn)}</span>
          <span className="tabular-nums">DOP {formatAmount(document.total)}</span>
          <DocumentStatusBadge status={document.status} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The home's summary of the Organization (implementation plan 8.2), from `GET /api/dashboard`:
 * what needs attention at DGII, recent documents, the health of each sequence, the certificate and
 * the received documents awaiting a decision. Shows the sections the API sent: those the user's
 * role may see.
 */
export function DashboardSummary() {
  const t = useTranslations('tenant.summary');
  const tTypes = useTranslations('ecf.types');
  const tContingency = useTranslations('contingency');
  const tCertificate = useTranslations('tenant.summary.certificateStates');
  const calendarDate = useCalendarDate();
  const summary = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard });
  useDocumentEvents(Boolean(summary.data?.documents));

  if (!summary.data) return <QueryStatus isPending={summary.isPending} error={summary.error} />;
  const { documents, sequences, certificate, approvals, contingencies, dgii } = summary.data;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {!!contingencies?.length && (
        <Card className="border-warning/40 md:col-span-2">
          <CardHeader>
            <CardTitle>
              <Link href={CONTINGENCY_PATH} className="underline-offset-4 hover:underline">
                {t('contingency')}
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-2 text-sm">
              {contingencies.map((contingency) => (
                <li key={contingency.id} className="flex flex-col gap-1">
                  <span className="font-medium">{tContingency(`kinds.${contingency.kind}`)}</span>
                  {contingency.pendingDocuments !== undefined && (
                    <span>{tContingency('pending', { count: contingency.pendingDocuments })}</span>
                  )}
                  <ContingencyDeadline contingency={contingency} />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {documents && (
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>{t('attention')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>{t('awaitingDgii', { count: documents.awaitingDgii })}</span>
              <span>{t('rejected', { count: documents.rejected })}</span>
            </p>
            {documents.attention.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('nothingToAttend')}</p>
            ) : (
              <DocumentRowsList documents={documents.attention} />
            )}
          </CardContent>
        </Card>
      )}

      {documents && (
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>{t('recent')}</CardTitle>
          </CardHeader>
          <CardContent>
            {documents.recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noDocuments')}</p>
            ) : (
              <DocumentRowsList documents={documents.recent} />
            )}
          </CardContent>
        </Card>
      )}

      {sequences && (
        <Card>
          <CardHeader>
            <CardTitle>
              <Link href={SEQUENCES_PATH} className="underline-offset-4 hover:underline">
                {t('sequences')}
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {sequences.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noSequences')}</p>
            ) : (
              <ul className="divide-y text-sm">
                {sequences.map((sequence) => (
                  <li
                    key={sequence.documentType}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span>
                      {sequence.documentType} · {tTypes(sequence.documentType)}
                      {sequence.expiresOn && (
                        <span className="block text-muted-foreground">
                          {t('expires', { date: calendarDate(sequence.expiresOn) })}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">{sequence.remaining}</span>
                      <Badge variant={HEALTH_BADGES[sequence.health]}>
                        {t(`health.${sequence.health}`)}
                      </Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <div className="flex flex-col gap-4">
        {certificate && (
          <Card>
            <CardHeader>
              <CardTitle>
                <Link href={CERTIFICATE_PATH} className="underline-offset-4 hover:underline">
                  {t('certificate')}
                </Link>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 text-sm">
              <Badge
                variant={
                  certificate.state === 'valid'
                    ? 'success'
                    : certificate.state === 'expiring'
                      ? 'warning'
                      : 'destructive'
                }
              >
                {tCertificate(certificate.state)}
              </Badge>
              {certificate.validTo && (
                <span className="text-muted-foreground">
                  {t('validUntil', { date: calendarDate(certificate.validTo.slice(0, 10)) })}
                </span>
              )}
            </CardContent>
          </Card>
        )}
        {approvals && (
          <Card>
            <CardHeader>
              <CardTitle>
                <Link href={RECEIVED_PATH} className="underline-offset-4 hover:underline">
                  {t('approvals')}
                </Link>
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {t('awaitingDecision', { count: approvals.awaiting })}
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle>{t('dgii')}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {t('environment', { environment: dgii.environment })}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
