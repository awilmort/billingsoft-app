'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ONBOARDING_QUERY_KEY } from '@/components/tenant/onboarding/onboarding-view';
import { api } from '@/lib/api';

/** On the home, until onboarding is complete: how many steps remain, and where to continue. */
export function OnboardingBanner() {
  const t = useTranslations('onboarding');
  const onboarding = useQuery({ queryKey: ONBOARDING_QUERY_KEY, queryFn: api.onboarding });
  if (!onboarding.data || onboarding.data.complete) return null;
  const remaining = onboarding.data.steps.filter((step) => !step.done).length;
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
