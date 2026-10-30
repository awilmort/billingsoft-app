'use client';

import type { CertificationStage, CertificationState } from '@billingsoft/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { AutomatedView } from '@/components/tenant/certification/automated-view';
import { ModeCards } from '@/components/tenant/certification/mode-cards';
import { StageList, StageProgress } from '@/components/tenant/certification/stage-list';
import { StagePanel } from '@/components/tenant/certification/stage-panels';
import { SwitchMode } from '@/components/tenant/certification/switch-mode';
import { MarkStageDone } from '@/components/tenant/certification/wizard-parts';
import { useCertification } from '@/components/tenant/certification/use-certification';
import { CERTIFICATE_PATH } from '@/lib/tenant-routes';

/**
 * The e-CF issuer certification wizard: DGII's process for authorizing the Organization to issue
 * e-CF, in stages. BillingSoft does what it can for the Organization at each one (signing DGII's
 * files, building and sending its test sets) and says what only the Organization can do in DGII's
 * portal. Where it stands is derived from the Organization's own records and what it confirmed.
 */
export function CertificationView() {
  const t = useTranslations('tenant.certification');
  const certification = useCertification();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('title')}
        description={t(`descriptions.${descriptionOf(certification.data)}`)}
      />
      {!certification.data && (
        <QueryStatus isPending={certification.isPending} error={certification.error} />
      )}
      {certification.data &&
        (certification.data.started ? (
          certification.data.mode === 'automated' ? (
            <AutomatedView state={certification.data} />
          ) : (
            <Wizard state={certification.data} />
          )
        ) : (
          <Introduction state={certification.data} />
        ))}
    </div>
  );
}

/** What the page says the certification is: the way chosen, or both before choosing. */
function descriptionOf(state: CertificationState | undefined) {
  if (!state?.started) return 'choose';
  return state.mode;
}

/** Before the Organization starts: what the process is, and what starting changes. */
function Introduction({ state }: { state: CertificationState }) {
  const t = useTranslations('tenant.certification.intro');

  return (
    <section
      aria-labelledby="certification-intro"
      className="flex max-w-3xl flex-col gap-4 rounded-xl border bg-card p-6"
    >
      <h2 id="certification-intro" className="text-lg font-semibold">
        {t('heading')}
      </h2>
      <p>{t('body')}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {(['signs', 'tests', 'guides', 'resumes'] as const).map((item) => (
          <li key={item}>{t(`points.${item}`)}</li>
        ))}
      </ul>
      <p className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
        {t('environment')}
      </p>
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
      <ModeCards canStart={state.certificateReady} />
    </section>
  );
}

/** The stages in order, and the steps of the one being looked at (the current one, unless chosen). */
function Wizard({ state }: { state: CertificationState }) {
  const t = useTranslations('tenant.certification');
  const current = state.stages.find(({ status }) => status === 'current')?.stage;
  // A stage the Organization chose holds only while the way on stays where it was: completing a
  // stage moves the wizard to the next one.
  const [chosen, setChosen] = useState<{
    stage: CertificationStage;
    current?: CertificationStage;
  }>();
  const shown =
    chosen && chosen.current === current ? chosen.stage : (current ?? state.stages.at(-1)!.stage);
  const choose = (stage: CertificationStage) => setChosen({ stage, current });
  const allDone = state.stages.every(({ status }) => status === 'done');

  const shownStage = state.stages.find(({ stage }) => stage === shown)!;

  return (
    <div className="grid gap-6 lg:grid-cols-[17rem_1fr]">
      <nav aria-label={t('stepper.label')} className="flex flex-col gap-3">
        <StageProgress stages={state.stages} />
        <label className="flex flex-col gap-1 text-sm lg:hidden">
          <span className="font-medium">{t('stepper.jump')}</span>
          <select
            className="h-11 rounded-md border bg-background px-3"
            value={shown}
            onChange={(event) => choose(event.target.value as CertificationStage)}
          >
            {state.stages.map(({ stage }) => (
              <option key={stage} value={stage}>
                {t(`stages.${stage}.title`)}
              </option>
            ))}
          </select>
        </label>
        <StageList
          stages={state.stages}
          selected={shown}
          onSelect={choose}
          className="hidden lg:flex"
        />
      </nav>
      <section aria-labelledby="stage-title" className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h2 id="stage-title" className="text-xl font-semibold tracking-tight">
            {t(`stages.${shown}.title`)}
          </h2>
          <p className="text-muted-foreground">{t(`stages.${shown}.summary`)}</p>
          {shownStage.status === 'upcoming' && (
            <p role="note" className="mt-2 rounded-lg border bg-muted/40 p-3 text-sm">
              {t('stepper.upcomingNote')}
            </p>
          )}
        </div>
        <StagePanel stage={shown} state={state} />
        {(shownStage.status !== 'done' || shownStage.markedComplete) && (
          <MarkStageDone stage={shown} marked={shownStage.markedComplete} />
        )}
        {!allDone && <SwitchMode current="guided" />}
      </section>
    </div>
  );
}
