'use client';

import type { CertificationProcess, PlatformOrganization } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';

export function ActiveBadge({ isActive }: { isActive: boolean }) {
  const t = useTranslations('platform.organizations');
  return (
    <Badge variant={isActive ? 'success' : 'destructive'}>
      {isActive ? t('active') : t('inactive')}
    </Badge>
  );
}

export function OnboardingBadge({ status }: { status: PlatformOrganization['onboardingStatus'] }) {
  const t = useTranslations('platform.organizations.onboardingStatus');
  return <Badge variant={status === 'complete' ? 'success' : 'warning'}>{t(status)}</Badge>;
}

const CERTIFICATION_VARIANTS = {
  not_started: 'neutral',
  in_progress: 'warning',
  needs_action: 'destructive',
  complete: 'success',
  certified: 'success',
} as const satisfies Record<CertificationProcess['status'], string>;

/** Where an Organization's DGII certification stands, in the words the partner API uses. */
export function CertificationStatusBadge({ status }: { status: CertificationProcess['status'] }) {
  const t = useTranslations('tenant.partnerOrganizations.certificationStatuses');
  return <Badge variant={CERTIFICATION_VARIANTS[status]}>{t(status)}</Badge>;
}
