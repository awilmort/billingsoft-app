'use client';

import { useTranslations } from 'next-intl';
import type { ActiveOrganization } from '@/components/tenant/tenant-session';

const SYSTEM_ROLE_NAMES = ['admin', 'staff', 'certifier'] as const;

/** A role's display name: system roles in the reader's language, custom roles as named. */
export function useRoleName(role: ActiveOrganization['role']): string {
  const t = useTranslations('tenant');
  if (!role) return t('home.noRole');
  const system = SYSTEM_ROLE_NAMES.find((name) => role.isSystem && name === role.name);
  return system ? t(`roleNames.${system}`) : role.name;
}
