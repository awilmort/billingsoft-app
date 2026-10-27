'use client';

import { useQuery } from '@tanstack/react-query';
import { Check, Circle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { api } from '@/lib/api';
import {
  CERTIFICATE_PATH,
  DOCUMENTS_PATH,
  SEQUENCES_PATH,
  SETTINGS_PATH,
} from '@/lib/tenant-routes';

export const ONBOARDING_QUERY_KEY = ['onboarding'] as const;

/** Where each step is done; the directory's is DGII's, so it has no page of ours. */
const STEP_LINKS = {
  profile: SETTINGS_PATH,
  certificate: CERTIFICATE_PATH,
  sequences: SEQUENCES_PATH,
  first_document: `${DOCUMENTS_PATH}/nuevo`,
} as const;

/** The Organization's steps from provisioning to issuing: done, or what to do next and where. */
export function OnboardingView() {
  const t = useTranslations('onboarding');
  const onboarding = useQuery({ queryKey: ONBOARDING_QUERY_KEY, queryFn: api.onboarding });

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      {!onboarding.data && (
        <QueryStatus isPending={onboarding.isPending} error={onboarding.error} />
      )}
      {onboarding.data && (
        <>
          {onboarding.data.complete && (
            <p role="status" className="rounded-xl border bg-card p-4 text-sm">
              {t('complete')}
            </p>
          )}
          <ol className="flex flex-col gap-3">
            {onboarding.data.steps.map(({ step, done }) => (
              <li key={step} className="flex gap-3 rounded-xl border bg-card p-4">
                {done ? (
                  <Check className="mt-0.5 size-5 shrink-0 text-success" aria-label={t('done')} />
                ) : (
                  <Circle
                    className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                    aria-label={t('pending')}
                  />
                )}
                <div className="flex flex-col gap-1 text-sm">
                  <span className="font-medium">{t(`steps.${step}.title`)}</span>
                  {!done && (
                    <span className="text-muted-foreground">{t(`steps.${step}.todo`)}</span>
                  )}
                  {!done && step !== 'directory' && (
                    <Link
                      href={STEP_LINKS[step]}
                      className="text-primary-deep underline-offset-4 hover:underline"
                    >
                      {t(`steps.${step}.action`)}
                    </Link>
                  )}
                  {!done && step === 'directory' && (
                    <dl className="mt-1 grid gap-1">
                      <dt className="text-muted-foreground">{t('receptionUrl')}</dt>
                      <dd>
                        <code className="break-all">{onboarding.data.peerUrls.reception}</code>
                      </dd>
                      <dt className="text-muted-foreground">{t('approvalUrl')}</dt>
                      <dd>
                        <code className="break-all">{onboarding.data.peerUrls.approval}</code>
                      </dd>
                    </dl>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
