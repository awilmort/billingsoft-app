'use client';

import { onboardingStepsFor, PRODUCTION_ONBOARDING_STEPS } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ONBOARDING_QUERY_KEY } from '@/components/tenant/onboarding/onboarding-view';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';

/**
 * On the home, until onboarding is complete: how many steps remain for this member, and where to
 * continue. Silent when none of the remaining steps is theirs to do.
 */
export function OnboardingBanner() {
  const t = useTranslations('onboarding');
  const { organization } = useTenantSession();
  const onboarding = useQuery({ queryKey: ONBOARDING_QUERY_KEY, queryFn: api.onboarding });
  if (!onboarding.data || onboarding.data.complete) return null;
  const { inProduction } = onboarding.data;
  // The steps about issuing in production are not the member's to do until the Organization is there.
  const remaining = onboardingStepsFor(onboarding.data.steps, organization.permissions).filter(
    ({ step, done }) =>
      !done && (inProduction || !(PRODUCTION_ONBOARDING_STEPS as readonly string[]).includes(step)),
  ).length;
  if (remaining === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
      <p className="flex-1">{t('banner', { count: remaining })}</p>
      <Link
        href="/primeros-pasos"
        className="font-medium text-primary-deep underline-offset-4 hover:underline"
      >
        {t('continue')}
      </Link>
    </div>
  );
}
