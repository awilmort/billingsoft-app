'use client';

import {
  totpConfirmRequestSchema,
  totpDisableRequestSchema,
  type TotpSetupResponse,
} from '@billingsoft/shared';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toString as qrSvg } from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus } from '@/components/auth/form-parts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { TotpCalls } from '@/lib/api';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

/** The enrollment URI as a QR code image (an SVG data URL: no canvas, allowed by the CSP). */
function useQrCode(uri: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void qrSvg(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then((svg) => {
      if (active) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    });
    return () => {
      active = false;
    };
  }, [uri]);
  return src;
}

/** A surface's Security page: its heading, then the two-step verification settings. */
export function SecurityPage(props: Parameters<typeof TwoFactorSettings>[0]) {
  const t = useTranslations('security');
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <TwoFactorSettings {...props} />
    </div>
  );
}

/**
 * Two-step verification for the signed-in account, on either surface: optional, turned on by
 * scanning a QR code (or typing the key) and confirming one code, turned off with the current
 * password. `onChanged` refreshes whatever shows the account's status.
 */
export function TwoFactorSettings({
  enabled,
  calls,
  onChanged,
}: {
  enabled: boolean;
  calls: TotpCalls;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('security');
  const [setup, setSetup] = useState<TotpSetupResponse | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const begin = useSubmit(async () => {
    setDone(null);
    setSetup(await calls.begin());
  });

  return (
    <section className="flex max-w-xl flex-col gap-4 rounded-xl border bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-5 text-primary" aria-hidden />
          {t('twoStepTitle')}
        </h2>
        <Badge variant={enabled ? 'success' : 'neutral'}>{enabled ? t('on') : t('off')}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {enabled ? t('onDescription') : t('offDescription')}
      </p>
      {done && <FormStatus>{done}</FormStatus>}

      {enabled ? (
        <DisableForm
          calls={calls}
          onDisabled={async () => {
            await onChanged();
            setDone(t('disabledDone'));
          }}
        />
      ) : setup ? (
        <ConfirmForm
          setup={setup}
          calls={calls}
          onCancel={() => setSetup(null)}
          onConfirmed={async () => {
            setSetup(null);
            await onChanged();
            setDone(t('enabledDone'));
          }}
        />
      ) : (
        <>
          <Button
            className="h-11 self-start"
            onClick={() => void begin.submit()}
            disabled={begin.pending}
          >
            {begin.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('enable')}
          </Button>
          <FormError error={begin.error} />
        </>
      )}
    </section>
  );
}

function ConfirmForm({
  setup,
  calls,
  onCancel,
  onConfirmed,
}: {
  setup: TotpSetupResponse;
  calls: TotpCalls;
  onCancel: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const t = useTranslations('security');
  const qrCode = useQrCode(setup.uri);
  const [code, setCode] = useState('');
  const confirm = useSchemaSubmit(totpConfirmRequestSchema, async (request) => {
    await calls.confirm(request.code);
    await onConfirmed();
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!(await confirm.submit({ code }))) setCode('');
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <p className="text-sm font-medium">{t('scan')}</p>
      <div className="flex size-48 items-center justify-center rounded-lg border bg-white p-2">
        {qrCode ? (
          // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimize
          <img src={qrCode} alt={t('qrAlt')} width={176} height={176} />
        ) : (
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {t('manualKey')}{' '}
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
          {setup.secret}
        </code>
      </p>
      <FormField
        label={t('codeLabel')}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        error={confirm.fieldErrors.code}
        required
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11" disabled={confirm.pending}>
          {confirm.pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('confirm')}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
      <FormError error={confirm.error} />
    </form>
  );
}

function DisableForm({ calls, onDisabled }: { calls: TotpCalls; onDisabled: () => Promise<void> }) {
  const t = useTranslations('security');
  const [password, setPassword] = useState('');
  const disable = useSchemaSubmit(totpDisableRequestSchema, async (request) => {
    await calls.disable(request.password);
    await onDisabled();
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await disable.submit({ password });
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <FormField
        label={t('currentPassword')}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={disable.fieldErrors.password}
        required
      />
      <Button
        type="submit"
        variant="destructive"
        className="h-11 self-start"
        disabled={disable.pending}
      >
        {disable.pending && <Loader2 className="animate-spin" aria-hidden />}
        {t('disable')}
      </Button>
      <FormError error={disable.error} />
    </form>
  );
}
