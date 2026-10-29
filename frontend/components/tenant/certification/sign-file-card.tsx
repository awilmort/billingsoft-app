'use client';

import type { SignedFileResponse } from '@billingsoft/shared';
import { Download, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/** Gives `file` to the browser to download. */
function download({ fileName, xml }: SignedFileResponse) {
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Signs a file DGII's portal generated (the application, the sworn declaration) with the
 * Organization's certificate, and hands the signed file back to upload in the portal.
 */
export function SignFileCard({ kind }: { kind: 'application' | 'declaration' }) {
  const t = useTranslations('tenant.certification.sign');
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [signed, setSigned] = useState<SignedFileResponse | null>(null);
  const { submit, pending, error, fieldErrors } = useSubmit(async (xml: string) => {
    const result = await api.signCertificationFile(kind, xml);
    setSigned(result);
    download(result);
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setUnreadable(false);
    let xml = '';
    if (file) {
      try {
        xml = await file.text();
      } catch {
        setUnreadable(true);
        return;
      }
    }
    // Sent even without a file, so the API says what is missing.
    await submit(xml);
  }

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      noValidate
    >
      <FormField
        ref={fileInput}
        label={t(`${kind}.file`)}
        type="file"
        accept=".xml,text/xml,application/xml"
        onChange={(event) => {
          setFile(event.target.files?.[0] ?? null);
          setSigned(null);
        }}
        error={unreadable ? t('unreadable') : fieldErrors.xml}
        hint={t(`${kind}.hint`)}
        required
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {pending ? t('signing') : t('sign')}
        </Button>
        {signed && (
          <>
            <p role="status" className="text-sm text-success">
              {t('signed', { fileName: signed.fileName })}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => download(signed)}>
              <Download aria-hidden />
              {t('downloadAgain')}
            </Button>
          </>
        )}
      </div>
      <FormError error={error} />
    </form>
  );
}
