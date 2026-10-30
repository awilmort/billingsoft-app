'use client';

import type { CertificationStage } from '@billingsoft/shared';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

export interface StageItem {
  stage: CertificationStage;
  status: 'done' | 'current' | 'upcoming';
}

/** How many stages are done, as both ways of completing the certification say it. */
export function StageProgress({ stages }: { stages: StageItem[] }) {
  const t = useTranslations('tenant.certification.stepper');
  const done = stages.filter(({ status }) => status === 'done').length;
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {done === stages.length ? t('allDone') : t('progress', { done, total: stages.length })}
    </p>
  );
}

/**
 * The certification's stages in order, each marked done, current or upcoming. With `onSelect`, a
 * stage can be chosen to look at (the wizard); without, it only shows where the process is, and
 * `detail` says what is going on in the current stage (the automated mode).
 */
export function StageList({
  stages,
  selected,
  onSelect,
  detail,
  className = 'flex',
}: {
  stages: StageItem[];
  selected?: CertificationStage;
  onSelect?: (stage: CertificationStage) => void;
  detail?: ReactNode;
  className?: string;
}) {
  const t = useTranslations('tenant.certification');
  return (
    <ol className={`flex-col gap-1 ${className}`}>
      {stages.map(({ stage, status }, index) => {
        const highlighted = onSelect ? stage === selected : status === 'current';
        const content = (
          <>
            <span
              aria-hidden
              className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                status === 'done'
                  ? 'border-success bg-success text-white'
                  : status === 'current'
                    ? 'border-primary text-primary'
                    : ''
              }`}
            >
              {status === 'done' ? <Check className="size-3.5" /> : index + 1}
            </span>
            <span className="flex flex-1 flex-col gap-0.5">
              <span>{t(`stages.${stage}.title`)}</span>
              {!onSelect && status === 'current' && detail && (
                <span className="text-xs font-normal text-muted-foreground">{detail}</span>
              )}
            </span>
            <span className="sr-only">{t(`stepper.${status}`)}</span>
          </>
        );
        const look = `flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm ${
          highlighted ? 'border-primary bg-muted font-medium' : 'border-transparent'
        } ${status === 'upcoming' ? 'text-muted-foreground' : ''}`;
        return (
          <li key={stage}>
            {onSelect ? (
              <button
                type="button"
                onClick={() => onSelect(stage)}
                aria-current={highlighted ? 'step' : undefined}
                className={`${look} transition-colors hover:bg-muted`}
              >
                {content}
              </button>
            ) : (
              <div aria-current={highlighted ? 'step' : undefined} className={look}>
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
