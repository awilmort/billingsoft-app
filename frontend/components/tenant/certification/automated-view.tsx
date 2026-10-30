'use client';

import type { AutomationProgress, CertificationState } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { OfvGuide } from '@/components/tenant/certification/ofv-guide';
import { SwitchMode } from '@/components/tenant/certification/switch-mode';
import { useSetCertification } from '@/components/tenant/certification/use-certification';
import { useStepLoop } from '@/components/tenant/certification/use-step-loop';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { CERTIFICATE_PATH } from '@/lib/tenant-routes';
import { useSubmit } from '@/lib/use-submit';

const POLL_INTERVAL_MS = 15_000;

/**
 * The fully automated certification: after the Organization asks DGII to become an issuer and
 * creates its portal password, BillingSoft signs in to DGII's certification portal, reads the step
 * it is at and does the rest, saying what it needs when it cannot go on.
 */
export function AutomatedView({ state }: { state: CertificationState }) {
  const t = useTranslations('tenant.certification.automated');
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <p className="text-muted-foreground">{t('description')}</p>
      {!state.certificateReady && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          {t('noCertificate')}{' '}
          <Link href={CERTIFICATE_PATH} className="text-primary-deep underline underline-offset-4">
            {t('uploadCertificate')}
          </Link>
        </p>
      )}
      {state.hasPortalPassword ? (
        <>
          <AutomationRunner />
          <PortalPasswordForm replacing />
        </>
      ) : (
        <>
          <OfvGuide />
          <PortalPasswordForm />
        </>
      )}
      <SwitchMode current="automated" />
    </div>
  );
}

/** The password of DGII's certification portal, which BillingSoft keeps encrypted to sign in with. */
function PortalPasswordForm({ replacing = false }: { replacing?: boolean }) {
  const t = useTranslations('tenant.certification.automated.password');
  const setCertification = useSetCertification();
  const [password, setPassword] = useState('');
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    setCertification(await api.saveCertificationPortalPassword(password));
    setPassword('');
  });

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      noValidate
    >
      <h3 className="font-semibold">{replacing ? t('replaceHeading') : t('heading')}</h3>
      <p className="text-sm text-muted-foreground">{t('hint')}</p>
      <FormField
        label={t('label')}
        type="password"
        autoComplete="off"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={fieldErrors.password}
        required
      />
      <p className="text-xs text-muted-foreground">{t('consent')}</p>
      <Button type="submit" className="self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {replacing ? t('replace') : t('save')}
      </Button>
      <FormError error={error} />
    </form>
  );
}

/** Runs the automation step by step, showing where DGII's portal is and what BillingSoft did. */
function AutomationRunner() {
  const t = useTranslations('tenant.certification.automated.run');
  const [progress, setProgress] = useState<AutomationProgress>();
  const loop = useStepLoop<AutomationProgress>({
    step: () => api.advanceCertificationAutomation(),
    show: setProgress,
    finished: ({ phase }) => phase !== 'working' && phase !== 'waiting',
    waiting: ({ phase }) => phase === 'waiting',
    pollIntervalMs: POLL_INTERVAL_MS,
  });

  return (
    <section
      aria-labelledby="automation-run"
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <h3 id="automation-run" className="font-semibold">
        {t('heading')}
      </h3>
      {progress && (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t(`phase.${progress.phase}`)}</p>
          {progress.portalStep && (
            <p className="text-muted-foreground">
              {t('portalStep', { step: progress.portalStep })}
            </p>
          )}
          {progress.message && <p>{progress.message}</p>}
        </div>
      )}
      <div className="flex gap-3">
        {loop.running ? (
          <Button type="button" variant="outline" onClick={loop.pause}>
            <Loader2 className="animate-spin" aria-hidden />
            {t('pause')}
          </Button>
        ) : (
          <Button type="button" onClick={loop.run}>
            {progress ? t('continue') : t('start')}
          </Button>
        )}
      </div>
      <FormError error={loop.error} />
    </section>
  );
}
