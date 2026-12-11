'use client';

import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Fragment } from 'react';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { platformApi } from '@/lib/api';
import { CertificationStatusBadge } from '@/components/platform/organization-badges';
import { ORGANIZATIONS_PATH, organizationCertificationPath } from '@/lib/platform-routes';

/** The step the DGII certification column follows: the one it is most often confused with. */
const CERTIFICATE_STEP = 'certificate';

/** Every active Organization's onboarding: which steps are done, and exactly which are missing. */
export function OnboardingBoard() {
  const t = useTranslations('platform.onboarding');
  const tSteps = useTranslations('onboarding.steps');
  const tStages = useTranslations('tenant.certification.stages');
  const board = useQuery({ queryKey: ['platform', 'onboarding'], queryFn: platformApi.onboarding });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
        <p className="text-sm text-muted-foreground">{t('certificateNote')}</p>
      </div>
      {!board.data && <QueryStatus isPending={board.isPending} error={board.error} />}
      {board.data?.organizations.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      {!!board.data?.organizations.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('organization')}
                </th>
                {board.data.organizations[0]!.steps.map(({ step }) => (
                  <Fragment key={step}>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {tSteps(`${step}.title`)}
                    </th>
                    {step === CERTIFICATE_STEP && (
                      <th scope="col" className="px-4 py-3 font-medium">
                        {t('certification')}
                      </th>
                    )}
                  </Fragment>
                ))}
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('status')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {board.data.organizations.map((organization) => (
                <tr key={organization.organizationId}>
                  <td className="px-4 py-3">
                    <Link
                      href={`${ORGANIZATIONS_PATH}/${organization.organizationId}`}
                      className="font-medium text-primary-deep underline-offset-4 hover:underline"
                    >
                      {organization.razonSocial}
                    </Link>
                    <span className="block text-muted-foreground tabular-nums">
                      RNC {organization.rnc}
                    </span>
                  </td>
                  {organization.steps.map(({ step, done }) => (
                    <Fragment key={step}>
                      <td className="px-4 py-3">
                        {done ? (
                          <Check className="size-4 text-success" aria-label={t('done')} />
                        ) : (
                          <X className="size-4 text-destructive" aria-label={t('missing')} />
                        )}
                      </td>
                      {step === CERTIFICATE_STEP && (
                        <td className="px-4 py-3">
                          <Link
                            href={organizationCertificationPath(organization.organizationId)}
                            className="flex flex-col items-start gap-1 underline-offset-4 hover:underline"
                          >
                            <CertificationStatusBadge status={organization.certification.status} />
                            {organization.certification.stage && (
                              <span className="text-xs text-muted-foreground">
                                {tStages(`${organization.certification.stage}.title`)}
                              </span>
                            )}
                          </Link>
                        </td>
                      )}
                    </Fragment>
                  ))}
                  <td className="px-4 py-3">
                    <Badge variant={organization.complete ? 'success' : 'warning'}>
                      {organization.complete
                        ? t('complete')
                        : t('missingSteps', {
                            steps: organization.steps
                              .filter((step) => !step.done)
                              .map(({ step }) => tSteps(`${step}.title`))
                              .join(', '),
                          })}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
