'use client';

import { useQuery } from '@tanstack/react-query';
import { Check, Loader2, Minus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { Badge } from '@/components/ui/badge';
import { useRoleName } from '@/components/tenant/role-name';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';

/**
 * Every permission BillingSoft has — from the API's catalog, never a list kept here — and which
 * ones the user's role grants in the active Organization.
 */
export function RolesView() {
  const t = useTranslations();
  const { organization } = useTenantSession();
  const roleName = useRoleName(organization.role);
  const catalog = useQuery({ queryKey: ['permissions'], queryFn: api.permissionCatalog });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('tenant.roles.title')}</h1>
        <p className="text-muted-foreground">{t('tenant.roles.description')}</p>
      </div>

      <section className="rounded-xl border bg-card">
        <h2 className="border-b px-4 py-3 text-sm font-medium">
          {t('tenant.home.role')}: {roleName}
        </h2>
        {catalog.isPending && (
          <Loader2
            className="m-4 size-5 animate-spin text-muted-foreground"
            aria-label={t('common.loading')}
          />
        )}
        {catalog.isError && (
          <div className="p-4">
            <FormError error={catalog.error} />
          </div>
        )}
        {catalog.data && (
          <ul className="divide-y">
            {catalog.data.permissions.map((permission) => {
              const granted = organization.permissions.includes(permission);
              return (
                <li key={permission} className="flex items-center justify-between gap-4 px-4 py-3">
                  <span className="flex flex-col">
                    <span className="text-sm">{t(`permissions.${permission}`)}</span>
                    <code className="text-xs text-muted-foreground">{permission}</code>
                  </span>
                  <Badge variant={granted ? 'success' : 'neutral'}>
                    {granted ? (
                      <Check aria-hidden className="size-3" />
                    ) : (
                      <Minus aria-hidden className="size-3" />
                    )}
                    {granted ? t('tenant.roles.granted') : t('tenant.roles.notGranted')}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
