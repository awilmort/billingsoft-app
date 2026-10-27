'use client';

import type { PlatformOrganization } from '@billingsoft/shared';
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
