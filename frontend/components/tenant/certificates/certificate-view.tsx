'use client';

import {
  uploadCertificateRequestSchema,
  type ActiveCertificate,
  type CertificateState,
  type CertificateSummary,
  type SigningEventSummary,
  type SigningOutcome,
} from '@billingsoft/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { Pager } from '@/components/shell/pager';
import { QueryStatus } from '@/components/tenant/billing/loading';
import {
  CERTIFICATES_QUERY_KEY,
  useCertificates,
} from '@/components/tenant/certificates/use-certificates';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { fileToBase64 } from '@/lib/files';
import { useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

const SIGNING_EVENTS_QUERY_KEY = [...CERTIFICATES_QUERY_KEY, 'signing-events'] as const;

const STATE_BADGES: Record<CertificateState, 'success' | 'warning' | 'destructive'> = {
  valid: 'success',
  expiring: 'warning',
  expired: 'destructive',
  not_yet_valid: 'warning',
};

const OUTCOME_BADGES: Record<SigningOutcome, 'success' | 'warning' | 'destructive'> = {
  signed: 'success',
  no_active_certificate: 'warning',
  certificate_not_yet_valid: 'warning',
  certificate_expired: 'warning',
  failed: 'destructive',
};

/**
 * The Organization's signing certificate (implementation plan 6.3): the active one and where it
 * stands, uploading or replacing it, the ones it replaced, and the log of every signing request.
 */
export function CertificateView() {
  const t = useTranslations('tenant.certificate');
  const certificates = useCertificates();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      {!certificates.data && (
        <QueryStatus isPending={certificates.isPending} error={certificates.error} />
      )}
      {certificates.data && (
        <>
          <CertificatePanel active={certificates.data.active} />
          {certificates.data.superseded.length > 0 && (
            <SupersededCertificates certificates={certificates.data.superseded} />
          )}
        </>
      )}
      <SigningLog />
    </div>
  );
}

/**
 * The certificate the Organization signs with and the way to upload or replace it: all of it that
 * the embeddable component shows, and the first thing of the dashboard's page.
 */
export function CertificatePanel({ active }: { active: ActiveCertificate | null }) {
  const t = useTranslations('tenant.certificate');
  return (
    <>
      {active ? (
        <ActiveCertificateCard certificate={active} />
      ) : (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('none')}</p>
      )}
      <UploadCertificateForm replacing={!!active} />
    </>
  );
}

function CertificateDetails({ certificate }: { certificate: CertificateSummary }) {
  const t = useTranslations('tenant.certificate');
  const moment = useMoment();
  const rows: [string, string][] = [
    [t('holder'), certificate.holder],
    [t('issuer'), certificate.issuer],
    [t('fingerprint'), certificate.fingerprint],
    [t('validFrom'), moment(certificate.validFrom)],
    [t('validTo'), moment(certificate.validTo)],
    [
      t('uploaded'),
      t('uploadedOn', { date: moment(certificate.uploadedAt), name: certificate.uploadedBy }),
    ],
  ];
  if (certificate.supersededAt) rows.push([t('supersededOn'), moment(certificate.supersededAt)]);
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ActiveCertificateCard({ certificate }: { certificate: ActiveCertificate }) {
  const t = useTranslations('tenant.certificate');
  const moment = useMoment();
  const notice = {
    valid: null,
    expiring: t('expiringNotice', { date: moment(certificate.validTo) }),
    expired: t('expiredNotice', { date: moment(certificate.validTo) }),
    not_yet_valid: t('notYetValidNotice', { date: moment(certificate.validFrom) }),
  }[certificate.state];
  return (
    <section
      aria-labelledby="active-certificate"
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="active-certificate" className="font-semibold">
          {t('activeTitle')}
        </h2>
        <Badge variant={STATE_BADGES[certificate.state]}>{t(`states.${certificate.state}`)}</Badge>
      </div>
      {notice && (
        <p
          role={certificate.state === 'expiring' ? 'status' : 'alert'}
          className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
        >
          {notice}
        </p>
      )}
      <CertificateDetails certificate={certificate} />
    </section>
  );
}

function UploadCertificateForm({ replacing }: { replacing: boolean }) {
  const t = useTranslations('tenant.certificate');
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [done, setDone] = useState(false);
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    uploadCertificateRequestSchema,
    async ({ p12 }) => {
      await api.uploadCertificate({ p12, password });
      setPassword('');
      setFile(null);
      setConfirmed(false);
      if (fileInput.current) fileInput.current.value = '';
      setDone(true);
      await queryClient.invalidateQueries({ queryKey: CERTIFICATES_QUERY_KEY });
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDone(false);
    setUnreadable(false);
    let p12 = '';
    if (file) {
      try {
        p12 = await fileToBase64(file);
      } catch {
        setUnreadable(true);
        return;
      }
    }
    // Checked even without a file, so every missing field is named at once.
    await submit({ p12, password });
  }

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      className="flex max-w-xl flex-col gap-4 rounded-xl border bg-card p-6"
      noValidate
    >
      <h2 className="font-semibold">{replacing ? t('replaceTitle') : t('uploadTitle')}</h2>
      <p className="text-sm text-muted-foreground">{t('uploadHint')}</p>
      <FormField
        ref={fileInput}
        label={t('file')}
        type="file"
        accept=".p12,.pfx,application/x-pkcs12"
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        error={unreadable ? t('fileUnreadable') : fieldErrors.p12}
        required
      />
      <FormField
        label={t('password')}
        type="password"
        autoComplete="off"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={fieldErrors.password}
        required
      />
      {replacing && (
        <div className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
          <p>{t('replaceWarning')}</p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {t('confirmReplace')}
          </label>
        </div>
      )}
      <Button
        type="submit"
        className="h-11 self-start"
        disabled={pending || (replacing && !confirmed)}
      >
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('uploading') : replacing ? t('replace') : t('upload')}
      </Button>
      {done && <FormStatus>{t('uploadDone')}</FormStatus>}
      <FormError error={error} />
    </form>
  );
}

function SupersededCertificates({ certificates }: { certificates: CertificateSummary[] }) {
  const t = useTranslations('tenant.certificate');
  return (
    <section aria-labelledby="superseded-certificates" className="flex flex-col gap-3">
      <h2 id="superseded-certificates" className="font-semibold">
        {t('supersededTitle')}
      </h2>
      {certificates.map((certificate) => (
        <div key={certificate.id} className="rounded-xl border bg-card p-6">
          <CertificateDetails certificate={certificate} />
        </div>
      ))}
    </section>
  );
}

function ActorName({ actor }: { actor: SigningEventSummary['actor'] }) {
  const t = useTranslations('tenant.certificate.actors');
  return actor.kind === 'user' ? actor.name : t(actor.kind, { name: actor.name });
}

function SigningLog() {
  const t = useTranslations('tenant.certificate');
  const moment = useMoment();
  const [page, setPage] = useState(1);
  const events = useQuery({
    queryKey: [...SIGNING_EVENTS_QUERY_KEY, page],
    queryFn: () => api.signingEvents(page),
    placeholderData: keepPreviousData,
  });

  return (
    <section aria-labelledby="signing-log" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="signing-log" className="font-semibold">
          {t('logTitle')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('logDescription')}</p>
      </div>
      {!events.data && <QueryStatus isPending={events.isPending} error={events.error} />}
      {events.data?.total === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('logEmpty')}</p>
      )}
      {!!events.data?.events.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('at')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('documentRef')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('actor')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('outcome')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {events.data.events.map((event) => (
                <tr key={event.id}>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {moment(event.at, { time: true })}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {event.documentRef === 'semilla' ? t('semilla') : event.documentRef}
                  </td>
                  <td className="px-4 py-3">
                    <ActorName actor={event.actor} />
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant={OUTCOME_BADGES[event.outcome]}>
                      {t(`outcomes.${event.outcome}`)}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {events.data && (
        <Pager
          page={page}
          pageSize={events.data.pageSize}
          total={events.data.total}
          onPage={setPage}
        />
      )}
    </section>
  );
}
