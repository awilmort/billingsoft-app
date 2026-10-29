'use client';

import type { CertificationSet, CertificationState, SetProgress } from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Loader2, Pause, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { CERTIFICATION_QUERY_KEY } from '@/components/tenant/certification/use-certification';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api, certificationFileUrl } from '@/lib/api';
import { fileToBase64 } from '@/lib/files';
import { useSubmit } from '@/lib/use-submit';

/** How long to wait before asking DGII again about a document it is still validating. */
const POLL_INTERVAL_MS = 2_000;

const STATUS_BADGES = {
  ready: 'neutral',
  in_process: 'warning',
  accepted: 'success',
  conditionally_accepted: 'success',
  rejected: 'destructive',
} as const;

const PROGRESS_FIELD = { data: 'dataSet', approvals: 'approvalSet' } as const;

type SetDocument = SetProgress['documents'][number];

/**
 * One of DGII's two test data sets: upload the Excel DGII gave, see what BillingSoft built from it,
 * send it to DGII's certification environment, and watch DGII's verdicts. Sending is a loop of
 * single steps (the API does one thing per call), so the page can show each one as it happens.
 */
export function SetPanel({
  set,
  progress,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  set: CertificationSet;
  progress?: SetProgress;
  pollIntervalMs?: number;
}) {
  const t = useTranslations('tenant.certification.set');
  const queryClient = useQueryClient();
  const stopped = useRef(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);

  // Leaving the page stops the loop; what was sent stays sent, and sending continues from there.
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  function show(next: SetProgress) {
    queryClient.setQueryData<CertificationState>(
      CERTIFICATION_QUERY_KEY,
      (state) => state && { ...state, [PROGRESS_FIELD[set]]: next },
    );
  }

  async function send() {
    stopped.current = false;
    setSending(true);
    setSendError(null);
    try {
      for (;;) {
        const next = await api.advanceCertificationSet(set);
        show(next);
        if (stopped.current || next.phase === 'complete' || next.phase === 'blocked') break;
        if (next.documents.some((document) => document.status === 'in_process')) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        }
        if (stopped.current) break;
      }
    } catch (err) {
      setSendError(err);
    } finally {
      setSending(false);
    }
  }

  const phase = progress?.phase;
  const documents = progress?.documents ?? [];
  const sentDocuments = documents.filter(({ kind }) => kind !== 'consumer');
  const sent = sentDocuments;
  const accepted = sent.filter(
    ({ status }) => status === 'accepted' || status === 'conditionally_accepted',
  ).length;
  const canReplace = !progress || phase === 'ready' || phase === 'blocked';

  return (
    <div className="flex flex-col gap-4">
      {progress && (
        <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium" role="status">
              {t(`phase.${phase!}`, { accepted, total: sent.length })}
            </p>
            {phase === 'complete' && <CheckCircle2 className="size-5 text-success" aria-hidden />}
          </div>
          <progress
            className="h-2 w-full"
            max={sent.length}
            value={accepted}
            aria-label={t('progress', { accepted, total: sent.length })}
          />
          {phase === 'blocked' && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {t('blocked')}
            </p>
          )}
          <ul className="flex flex-col divide-y text-sm">
            {sentDocuments.map((document) => (
              <DocumentRow key={`${document.kind}-${document.key}`} document={document} />
            ))}
          </ul>
          {phase !== 'complete' && phase !== 'blocked' && (
            <div className="flex flex-wrap items-center gap-3">
              {sending ? (
                <Button type="button" variant="outline" onClick={() => (stopped.current = true)}>
                  <Pause aria-hidden />
                  {t('pause')}
                </Button>
              ) : (
                <Button type="button" onClick={() => void send()}>
                  <Send aria-hidden />
                  {phase === 'ready' ? t('send') : t('resume')}
                </Button>
              )}
              {sending && (
                <span
                  role="status"
                  className="inline-flex items-center gap-2 text-sm text-muted-foreground"
                >
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {t('sending')}
                </span>
              )}
            </div>
          )}
          <FormError error={sendError} />
        </div>
      )}
      {canReplace && <UploadSet set={set} replacing={!!progress} />}
    </div>
  );
}

function DocumentRow({ document }: { document: SetDocument }) {
  const t = useTranslations('tenant.certification.set');
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t(`document.${document.kind}`, { type: document.type, key: document.key })}</span>
        <Badge variant={STATUS_BADGES[document.status]}>
          {document.status === 'in_process' && (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          )}
          {t(`status.${document.status}`)}
        </Badge>
      </div>
      {document.messages.length > 0 && (
        <ul className="text-xs text-muted-foreground">
          {document.messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * The full consumer invoices (under DOP 250,000) of the data set, which DGII's portal takes once
 * their summaries are accepted: not sent from here, so they are offered to download.
 */
export function ConsumerDownloads({ progress }: { progress?: SetProgress }) {
  const t = useTranslations('tenant.certification.set');
  const invoices = progress?.documents.filter(({ kind }) => kind === 'consumer') ?? [];
  if (invoices.length === 0) return <p>{t('noInvoices')}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {invoices.map((invoice) => (
        <li
          key={invoice.key}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
        >
          <span>{t('document.consumer', { type: invoice.type, key: invoice.key })}</span>
          <Button asChild variant="outline" size="sm">
            <a href={certificationFileUrl('data', 'consumer', invoice.key)} download>
              <Download aria-hidden />
              {t('download')}
            </a>
          </Button>
        </li>
      ))}
    </ul>
  );
}

function UploadSet({ set, replacing }: { set: CertificationSet; replacing: boolean }) {
  const t = useTranslations('tenant.certification.set');
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const { submit, pending, error, fieldErrors } = useSubmit(async (xlsx: string) => {
    await api.importCertificationSet(set, xlsx);
    setFile(null);
    if (fileInput.current) fileInput.current.value = '';
    await queryClient.invalidateQueries({ queryKey: CERTIFICATION_QUERY_KEY });
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setUnreadable(false);
    let xlsx = '';
    if (file) {
      try {
        xlsx = await fileToBase64(file);
      } catch {
        setUnreadable(true);
        return;
      }
    }
    // Sent even without a file, so the API says what is missing.
    await submit(xlsx);
  }

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      noValidate
    >
      <FormField
        ref={fileInput}
        label={replacing ? t('replaceFile') : t('file')}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        error={unreadable ? t('unreadable') : fieldErrors.xlsx}
        hint={t(`hint.${set}`)}
        required
      />
      <Button type="submit" className="self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('preparing') : t('prepare')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
