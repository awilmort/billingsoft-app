'use client';

import {
  certificationProcessOf,
  type CertificationProcess,
  type CertificationState,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { CertificationStatusBadge } from '@/components/platform/organization-badges';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { QueryStatus } from '@/components/tenant/billing/loading';
import {
  AutomationNotice,
  automatedStages,
  TestsProgress,
} from '@/components/tenant/certification/automated-view';
import { setKindRows } from '@/components/tenant/certification/kind-progress';
import {
  StageList,
  StageProgress,
  type StageItem,
} from '@/components/tenant/certification/stage-list';
import { platformApi } from '@/lib/api';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';

/**
 * Where one Organization stands in DGII's certification as an issuer, read-only: the stages, what
 * the automated process is doing or why it stopped, and what DGII accepted of each test. It is the
 * Organization's own wizard state, so it never disagrees with what the Organization (or the partner
 * acting for it) sees.
 */
export function OrganizationCertification({ id }: { id: string }) {
  const t = useTranslations('platform.certification');
  const organization = useQuery({
    queryKey: [...ORGANIZATIONS_QUERY_KEY, id],
    queryFn: () => platformApi.organization(id),
  });
  const certification = useQuery({
    queryKey: [...ORGANIZATIONS_QUERY_KEY, id, 'certification'],
    queryFn: () => platformApi.organizationCertification(id),
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link
        href={`${ORGANIZATIONS_PATH}/${encodeURIComponent(id)}`}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('back')}
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        {organization.data && (
          <p className="font-medium">{organization.data.organization.razonSocial}</p>
        )}
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      {!certification.data && (
        <QueryStatus isPending={certification.isPending} error={certification.error} />
      )}
      {organization.isError && <FormError error={organization.error} />}
      {certification.data && <Progress state={certification.data} />}
    </div>
  );
}

/** The process as the API reports it, from the Organization's own state. */
const processOf = (state: CertificationState): CertificationProcess =>
  certificationProcessOf(state.environment, state.started, state.automation);

/** The stages as the way the Organization completes the certification counts them. */
const stagesOf = (state: CertificationState): StageItem[] =>
  state.mode === 'automated' ? automatedStages(state) : state.stages;

function Progress({ state }: { state: CertificationState }) {
  const t = useTranslations('platform.certification');
  const process = processOf(state);

  return (
    <>
      <Summary state={state} process={process} />
      {process.status === 'not_started' && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('notStarted')}</p>
      )}
      {process.status === 'complete' && (
        <p role="note" className="rounded-xl border border-warning/40 bg-warning/5 p-6 text-sm">
          {t('completeNote')}
        </p>
      )}
      {process.status === 'certified' && (
        <p className="rounded-xl border border-success/40 bg-success/5 p-6">{t('certified')}</p>
      )}
      {process.status !== 'not_started' && process.status !== 'certified' && (
        <>
          <Stages state={state} />
          {state.mode === 'automated' && (
            <Section title={t('automation')}>
              <AutomationNotice state={state} />
            </Section>
          )}
          <Tests state={state} />
        </>
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Where the Organization is, and what its certificate and DGII portal account are. */
function Summary({ state, process }: { state: CertificationState; process: CertificationProcess }) {
  const t = useTranslations('platform.certification');
  const tAmbientes = useTranslations('platform.ambientes');
  const rows: [string, ReactNode][] = [
    [t('status'), <CertificationStatusBadge key="status" status={process.status} />],
    [t('environment'), tAmbientes(state.environment)],
    ...(state.started ? [[t('mode'), t(`modes.${state.mode}`)] as [string, ReactNode]] : []),
    [t('certificate'), state.certificateReady ? t('certificateReady') : t('certificateMissing')],
    ...(state.started && state.mode === 'automated'
      ? [
          [
            t('portalPassword'),
            state.hasPortalPassword ? t('portalPasswordKept') : t('portalPasswordMissing'),
          ] as [string, ReactNode],
        ]
      : []),
  ];

  return (
    <Section title={t('summary')}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/** The stages in order; in the current one of a guided certification, the confirmations still missing. */
function Stages({ state }: { state: CertificationState }) {
  const t = useTranslations('platform.certification');
  const stages = stagesOf(state);
  const confirmations =
    state.stages.find(({ status }) => status === 'current')?.confirmations ?? [];
  const detail =
    state.mode === 'guided' &&
    confirmations.length > 0 &&
    t('confirmations', {
      done: confirmations.filter(({ done }) => done).length,
      total: confirmations.length,
    });

  return (
    <Section title={t('stages')}>
      <StageProgress stages={stages} />
      <StageList stages={stages} detail={detail} />
    </Section>
  );
}

/** What DGII accepted of each test, kind by kind: the data set, the approvals and the simulation. */
function Tests({ state }: { state: CertificationState }) {
  const t = useTranslations('platform.certification');
  const sets = [
    ['data', setKindRows(state.dataSet)],
    ['approvals', setKindRows(state.approvalSet)],
    ['simulation', state.simulation.requirements],
  ] as const;

  return (
    <Section title={t('tests')}>
      {sets.map(([set, rows]) => (
        <div key={set} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t(`sets.${set}`)}</h3>
          <TestsProgress rows={[...rows]} />
        </div>
      ))}
    </Section>
  );
}
