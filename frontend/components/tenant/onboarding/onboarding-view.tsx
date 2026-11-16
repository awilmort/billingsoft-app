'use client';

import { onboardingStepsFor, PRODUCTION_ONBOARDING_STEPS } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Circle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';
import {
  CERTIFICATE_PATH,
  DOCUMENTS_PATH,
  SEQUENCES_PATH,
  SETTINGS_PATH,
} from '@/lib/tenant-routes';

export const ONBOARDING_QUERY_KEY = ['onboarding'] as const;

/** Where each step is done. */
const STEP_LINKS = {
  profile: SETTINGS_PATH,
  certificate: CERTIFICATE_PATH,
  sequences: SEQUENCES_PATH,
  first_document: `${DOCUMENTS_PATH}/nuevo`,
} as const;

/**
 * The Organization's steps from provisioning to issuing that this member can act on: done, or what
 * to do next and where.
 */
export function OnboardingView() {
  const t = useTranslations('onboarding');
  const { organization } = useTenantSession();
  const onboarding = useQuery({ queryKey: ONBOARDING_QUERY_KEY, queryFn: api.onboarding });
  const mine = onboardingStepsFor(onboarding.data?.steps ?? [], organization.permissions);
  /** A step about issuing in production waits for the Organization to be there: nothing to do yet. */
  const waitsForProduction = (step: (typeof mine)[number]['step']) =>
    !onboarding.data?.inProduction &&
    (PRODUCTION_ONBOARDING_STEPS as readonly string[]).includes(step);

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
          {!onboarding.data.complete &&
            mine.every(({ step, done }) => done || waitsForProduction(step)) && (
              <p role="status" className="rounded-xl border bg-card p-4 text-sm">
                {t('nothingForYou')}
              </p>
            )}
          <ol className="flex flex-col gap-3">
            {mine.map(({ step, done }) => (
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
                  {!done && waitsForProduction(step) && (
                    <span className="text-muted-foreground">{t('waitsForProduction')}</span>
                  )}
                  {!done && !waitsForProduction(step) && (
                    <span className="text-muted-foreground">{t(`steps.${step}.todo`)}</span>
                  )}
                  {!done && !waitsForProduction(step) && (
                    <Link
                      href={STEP_LINKS[step]}
                      className="text-primary-deep underline-offset-4 hover:underline"
                    >
                      {t(`steps.${step}.action`)}
                    </Link>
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
