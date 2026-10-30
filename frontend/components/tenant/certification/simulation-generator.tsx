'use client';

import type { CertificationState, SimulationProgress } from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, Pause, Play, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { POLL_INTERVAL_MS } from '@/components/tenant/certification/set-panel';
import { CERTIFICATION_QUERY_KEY } from '@/components/tenant/certification/use-certification';
import { useStepLoop } from '@/components/tenant/certification/use-step-loop';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

const STATUS_BADGES = {
  pending: 'neutral',
  in_process: 'warning',
  rejected: 'destructive',
  complete: 'success',
} as const;

type Requirement = SimulationProgress['requirements'][number];

/**
 * Stage 4, the simulation: BillingSoft issues and sends every document DGII asks for, kind by
 * kind, and shows what DGII made of each as it happens. Like sending a set, a loop of single
 * steps (the API does one thing per call). Each run retries first the kinds DGII rejected.
 */
export function SimulationGenerator({
  progress,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  progress: SimulationProgress;
  pollIntervalMs?: number;
}) {
  const t = useTranslations('tenant.certification.panels.simulation');
  const queryClient = useQueryClient();
  const { running, error, run, pause } = useStepLoop({
    step: (first) => api.advanceCertificationSimulation(first),
    show: (next: SimulationProgress) =>
      queryClient.setQueryData<CertificationState>(
        CERTIFICATION_QUERY_KEY,
        (state) => state && { ...state, simulation: next },
      ),
    finished: ({ phase }) => phase === 'complete' || phase === 'blocked',
    waiting: ({ phase }) => phase === 'waiting',
    pollIntervalMs,
  });

  const { phase, requirements } = progress;
  const total = requirements.reduce((sum, { required }) => sum + required, 0);
  const accepted = requirements.reduce(
    (sum, { accepted, required }) => sum + Math.min(accepted, required),
    0,
  );
  const started = accepted > 0 || requirements.some(({ status }) => status !== 'pending');

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium" role="status">
          {t(`phase.${phase}`, { accepted, total })}
        </p>
        {phase === 'complete' && <CheckCircle2 className="size-5 text-success" aria-hidden />}
      </div>
      <progress
        className="h-2 w-full"
        max={total}
        value={accepted}
        aria-label={t('progress', { accepted, total })}
      />
      {phase === 'blocked' && !running && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {t('blocked')}
        </p>
      )}
      <ul className="flex flex-col divide-y text-sm">
        {requirements.map((requirement) => (
          <RequirementRow key={requirement.id} requirement={requirement} />
        ))}
      </ul>
      {phase !== 'complete' && (
        <div className="flex flex-wrap items-center gap-3">
          {running ? (
            <>
              <Button type="button" variant="outline" onClick={pause}>
                <Pause aria-hidden />
                {t('pause')}
              </Button>
              <span
                role="status"
                className="inline-flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t('running')}
              </span>
            </>
          ) : (
            <Button type="button" onClick={run}>
              {phase === 'blocked' ? <RotateCcw aria-hidden /> : <Play aria-hidden />}
              {phase === 'blocked' ? t('retry') : started ? t('resume') : t('start')}
            </Button>
          )}
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}

function RequirementRow({ requirement }: { requirement: Requirement }) {
  const t = useTranslations('tenant.certification.panels.simulation');
  const kinds = useTranslations('tenant.certification.kinds');
  const { id, accepted, required, status, messages } = requirement;
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-foreground">{kinds(id)}</span>
        <span className="inline-flex items-center gap-2">
          {t('count', { accepted, required })}
          <Badge variant={STATUS_BADGES[status]}>
            {status === 'in_process' && <Loader2 className="size-3 animate-spin" aria-hidden />}
            {t(`status.${status}`)}
          </Badge>
        </span>
      </div>
      <progress
        className="h-1.5 w-full"
        max={required}
        value={Math.min(accepted, required)}
        aria-label={t('countLabel', { kind: kinds(id), accepted, required })}
      />
      {messages.length > 0 && (
        <ul className="text-xs text-muted-foreground">
          {messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
