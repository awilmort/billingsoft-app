'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AuthCard } from '@/components/auth/auth-card';
import { FormError } from '@/components/auth/form-parts';
import { FullPageError, FullPageSpinner } from '@/components/shell/status-screens';
import { NoAccess } from '@/components/tenant/no-access';
import { useMeQuery } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';
import { safeNextPath } from '@/lib/safe-next';
import { useLoginRedirect } from '@/lib/use-session';

/**
 * Shown after signing in with several Organizations, before entering the dashboard: picking one
 * points the session at it, then continues to `next` (same-site paths only).
 */
export function OrganizationPicker({ next }: { next?: string }) {
  const t = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useMeQuery();
  const signingIn = useLoginRedirect(me.error);
  const select = useMutation({
    mutationFn: api.selectOrganization,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      router.replace(safeNextPath(next));
    },
  });

  if (me.error && !signingIn) {
    return <FullPageError error={me.error} onRetry={() => void me.refetch()} />;
  }
  if (!me.data || signingIn) return <FullPageSpinner />;
  if (me.data.organizations.length === 0) return <NoAccess />;

  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={t('tenant.picker.title')}
      description={t('tenant.picker.description')}
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-2">
          {me.data.organizations.map((organization) => (
            <li key={organization.id}>
              <button
                type="button"
                onClick={() => select.mutate(organization.id)}
                disabled={select.isPending}
                className="flex min-h-14 w-full items-center gap-3 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <Building2 className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{organization.razonSocial}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('tenant.picker.rnc', { rnc: organization.rnc })}
                  </span>
                </span>
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <FormError error={select.error} />
      </div>
    </AuthCard>
  );
}
