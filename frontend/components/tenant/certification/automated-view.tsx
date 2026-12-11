'use client';

import {
  CERTIFICATION_STAGES,
  PORTAL_STEP_STAGES,
  portalPasswordRequestSchema,
  type CertificationState,
} from '@billingsoft/shared';
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, PauseCircle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { useEmbed } from '@/components/embed/embed-context';
import { OfvGuide } from '@/components/tenant/certification/ofv-guide';
import {
  StageList,
  StageProgress,
  type StageItem,
} from '@/components/tenant/certification/stage-list';
import {
  KindRows,
  setKindRows,
  totalsOf,
  type KindRow,
} from '@/components/tenant/certification/kind-progress';
import { SwitchMode } from '@/components/tenant/certification/switch-mode';
import { useSetCertification } from '@/components/tenant/certification/use-certification';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { CERTIFICATE_PATH } from '@/lib/tenant-routes';
import { useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

/** The portal step whose tests are the simulation, not one of the two test sets. */
const SIMULATION_PORTAL_STEP = 4;

/**
 * The stages, as far as DGII's portal is: the stages whose portal steps are behind the current one
 * are done. Before BillingSoft has signed in, the Organization is still on the requirements.
 */
export function automatedStages({ automation }: CertificationState): StageItem[] {
  const step = automation.portalStep;
  return CERTIFICATION_STAGES.map((stage) => {
    const steps: readonly number[] = PORTAL_STEP_STAGES[stage];
    if (automation.phase === 'complete') return { stage, status: 'done' };
    if (step === undefined)
      return { stage, status: stage === 'requirements' ? 'current' : 'upcoming' };
    if (steps.includes(step)) return { stage, status: 'current' };
    return { stage, status: steps.every((other) => other < step) ? 'done' : 'upcoming' };
  });
}

/** The kinds of document DGII asks for at the step's tests, with how many it accepted of each. */
function testRows({ automation, dataSet, approvalSet, simulation }: CertificationState): KindRow[] {
  switch (automation.portalStep) {
    case 2:
      return setKindRows(dataSet);
    case 3:
      return setKindRows(approvalSet);
    case SIMULATION_PORTAL_STEP:
      return simulation.requirements;
    default:
      return [];
  }
}

/** What the automation is doing or did last, in a sentence. */
export function useActivityText() {
  const t = useTranslations('tenant.certification.automated.run');
  return (state: CertificationState) => {
    const { phase, activity } = state.automation;
    if (activity === 'sending_test_set')
      return t('activity.sending_test_set', totalsOf(testRows(state)));
    if (activity === 'portal_unreachable' && phase === 'blocked') {
      return t('activity.portal_unreachable_blocked');
    }
    if (phase === 'idle' && activity !== 'password_rejected') {
      return activity ? t('phase.paused') : t('phase.idle');
    }
    return activity ? t(`activity.${activity}`) : t(`phase.${phase}`);
  };
}

/**
 * The fully automated certification: after the Organization asks DGII to become an issuer and
 * creates its portal password, BillingSoft signs in to DGII's certification portal, reads the step
 * it is at and does the rest in the background, saying at every moment what it is doing.
 */
export function AutomatedView({ state }: { state: CertificationState }) {
  const t = useTranslations('tenant.certification');
  const activityText = useActivityText();
  const { embedded } = useEmbed();
  const stages = automatedStages(state);
  const { automation } = state;
  const complete = automation.phase === 'complete';

  return (
    <div className="grid gap-6 lg:grid-cols-[17rem_1fr]">
      <nav aria-label={t('stepper.label')} className="flex flex-col gap-3">
        <StageProgress stages={stages} />
        <StageList stages={stages} detail={activityText(state)} />
      </nav>
      <section className="flex min-w-0 max-w-3xl flex-col gap-5">
        {!state.certificateReady && !complete && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
          >
            {embedded ? (
              t('automated.noCertificateEmbedded')
            ) : (
              <>
                {t('automated.noCertificate')}{' '}
                <Link
                  href={CERTIFICATE_PATH}
                  className="text-primary-deep underline underline-offset-4"
                >
                  {t('automated.uploadCertificate')}
                </Link>
              </>
            )}
          </p>
        )}
        {automation.phase === 'needs_password' ? (
          <>
            {automation.activity === 'password_rejected' && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
              >
                {t('automated.run.activity.password_rejected')}
              </p>
            )}
            <OfvGuide />
            <section
              aria-labelledby="portal-password"
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
            >
              <h3 id="portal-password" className="font-semibold">
                {t('automated.password.heading')}
              </h3>
              <PortalPasswordForm />
            </section>
          </>
        ) : (
          <>
            <AutomationStatus state={state} stages={stages} />
            {!complete && <PortalPasswordCard />}
          </>
        )}
        {!complete && !embedded && <SwitchMode current="automated" />}
      </section>
    </div>
  );
}

/** Whether BillingSoft is working in DGII's portal now, or waiting for it to answer. */
const isActive = ({ phase }: CertificationState['automation']) =>
  phase === 'running' || phase === 'waiting';

/**
 * What the automation is doing now, or why it stopped: the sentence, DGII's own words and what the
 * Organization can do about it, and when it last changed. Whoever follows the process reads this.
 */
export function AutomationNotice({ state }: { state: CertificationState }) {
  const t = useTranslations('tenant.certification');
  const moment = useMoment();
  const activityText = useActivityText();
  const { automation } = state;
  const Icon = {
    idle: PauseCircle,
    needs_password: KeyRound,
    running: Loader2,
    waiting: Loader2,
    blocked: AlertTriangle,
    complete: CheckCircle2,
  }[automation.phase];

  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${
        automation.phase === 'blocked'
          ? 'border-destructive/40 bg-destructive/5'
          : automation.phase === 'complete'
            ? 'border-success/40 bg-success/5'
            : 'bg-muted/30'
      }`}
    >
      <Icon
        aria-hidden
        className={`mt-0.5 size-5 shrink-0 ${isActive(automation) ? 'animate-spin' : ''}`}
      />
      <div className="flex flex-col gap-1">
        <p className="font-medium">{activityText(state)}</p>
        {automation.phase === 'blocked' && automation.message && (
          <p className="whitespace-pre-line text-muted-foreground">
            {(automation.activity === 'application_rejected' ||
              automation.activity === 'test_set_rejected' ||
              automation.activity === 'printed_rejected' ||
              automation.activity === 'declaration_rejected' ||
              automation.activity === 'communication_rejected') &&
              `${t('automated.run.dgiiSaid')} `}
            {automation.message}
          </p>
        )}
        {automation.phase === 'blocked' && automation.hint && (
          <p>{t(`automated.run.hint.${automation.hint}`)}</p>
        )}
        {automation.updatedAt && (
          <p className="text-xs text-muted-foreground">
            {t('automated.run.updated', { time: moment(automation.updatedAt, { time: true }) })}
          </p>
        )}
      </div>
    </div>
  );
}

/** Where the automation is, what it is doing, and the way to start, pause or retry it. */
function AutomationStatus({ state, stages }: { state: CertificationState; stages: StageItem[] }) {
  const t = useTranslations('tenant.certification');
  const setCertification = useSetCertification();
  const { automation } = state;
  const { submit, pending, error } = useSubmit(async (action: 'start' | 'pause') => {
    setCertification(
      action === 'start'
        ? await api.startCertificationAutomation()
        : await api.pauseCertificationAutomation(),
    );
  });
  const current = stages.find(({ status }) => status === 'current')?.stage;
  const active = isActive(automation);

  return (
    <section
      aria-labelledby="automation-status"
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
    >
      <div className="flex flex-col gap-1">
        <h2 id="automation-status" className="text-xl font-semibold tracking-tight">
          {current ? t(`stages.${current}.title`) : t('automated.run.finishedHeading')}
        </h2>
      </div>
      <AutomationNotice state={state} />
      {automation.phase !== 'complete' && <TestsProgress rows={testRows(state)} />}
      {automation.phase !== 'complete' && (
        <div className="flex flex-wrap gap-3">
          {active ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => void submit('pause')}
            >
              {t('automated.run.pause')}
            </Button>
          ) : (
            <Button
              type="button"
              disabled={pending || !state.certificateReady}
              onClick={() => void submit('start')}
            >
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {automation.phase === 'blocked'
                ? t('automated.run.retry')
                : automation.activity
                  ? t('automated.run.continue')
                  : t('automated.run.start')}
            </Button>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t('automated.run.background')}</p>
      <FormError error={error} />
    </section>
  );
}

/** What DGII accepted of the tests of the step, kind by kind: what the Organization waits for. */
export function TestsProgress({ rows }: { rows: KindRow[] }) {
  const t = useTranslations('tenant.certification.automated.run');
  if (rows.length === 0) return null;
  const { accepted, total } = totalsOf(rows);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{t('accepted', { accepted, total })}</p>
        <progress
          className="h-2 w-full"
          max={total}
          value={accepted}
          aria-label={t('accepted', { accepted, total })}
        />
      </div>
      <KindRows rows={rows} />
    </div>
  );
}

/** The portal password, kept: changing it is rare, so it is done in a modal. */
function PortalPasswordCard() {
  const t = useTranslations('tenant.certification.automated.password');
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 p-4 text-sm">
      <p className="flex items-center gap-2">
        <KeyRound aria-hidden className="size-4" />
        {t('kept')}
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            {t('change')}
          </Button>
        </DialogTrigger>
        <DialogContent title={t('replaceHeading')} description={t('hint')} closeLabel={t('close')}>
          <PortalPasswordForm onSaved={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The password of DGII's certification portal, which BillingSoft keeps encrypted to sign in with. */
function PortalPasswordForm({ onSaved }: { onSaved?: () => void }) {
  const t = useTranslations('tenant.certification.automated.password');
  const setCertification = useSetCertification();
  const [password, setPassword] = useState('');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    portalPasswordRequestSchema,
    async (request) => {
      setCertification(await api.saveCertificationPortalPassword(request.password));
      setPassword('');
      onSaved?.();
    },
  );

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit({ password });
      }}
      className="flex flex-col gap-3"
      noValidate
    >
      {!onSaved && <p className="text-sm text-muted-foreground">{t('hint')}</p>}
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
        {onSaved ? t('replace') : t('save')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
