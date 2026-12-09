'use client';

import type { Permission } from '@billingsoft/shared';
import { ShieldAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { usePermission, useTenantSession } from '@/components/tenant/tenant-session';

/**
 * Renders `children` only when the active membership grants `permission`. It mirrors the API's
 * check — hiding what the API would refuse anyway — and never replaces it.
 */
export function Can({
  permission,
  children,
  fallback = null,
}: {
  permission: Permission;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return usePermission(permission) ? children : fallback;
}

/** A page that needs `permission`: an explanation instead of the page when it is not granted. */
export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children: ReactNode;
}) {
  const t = useTranslations('tenant.forbidden');
  return (
    <Can
      permission={permission}
      fallback={
        <section className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-6">
          <ShieldAlert className="size-6 text-warning" aria-hidden />
          <h1 className="text-lg font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </section>
      }
    >
      {children}
    </Can>
  );
}

/** A page of a partner's own: an explanation instead when this Organization is not a partner. */
export function RequirePartner({ children }: { children: ReactNode }) {
  const t = useTranslations('tenant.notPartner');
  const { organization } = useTenantSession();
  if (organization.isPartner) return children;
  return (
    <section className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-6">
      <ShieldAlert className="size-6 text-warning" aria-hidden />
      <h1 className="text-lg font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('description')}</p>
    </section>
  );
}

/** A page of the API, which not every plan includes: an explanation instead when this one does not. */
export function RequireApiAccess({ children }: { children: ReactNode }) {
  const t = useTranslations('tenant.noApiAccess');
  const { organization } = useTenantSession();
  if (organization.apiAccess) return children;
  return (
    <section className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-6">
      <ShieldAlert className="size-6 text-warning" aria-hidden />
      <h1 className="text-lg font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('description')}</p>
    </section>
  );
}
