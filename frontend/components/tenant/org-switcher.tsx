'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronsUpDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api, errorMessage } from '@/lib/api';

/**
 * The active Organization in the top bar. With more than one membership it is a switcher: picking
 * another points the session at it (`POST /api/auth/active-organization`) and refetches every
 * query — no reload, no new sign-in, same page.
 */
export function OrgSwitcher() {
  const t = useTranslations();
  const { me, organization } = useTenantSession();
  const queryClient = useQueryClient();
  const switching = useMutation({
    mutationFn: api.selectOrganization,
    // Refetch even on failure: a refused switch usually means the list itself changed.
    onSettled: () => queryClient.invalidateQueries(),
  });

  const current = (
    <>
      <Building2 className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">{organization.razonSocial}</span>
    </>
  );

  if (me.organizations.length < 2) {
    return <p className="flex min-w-0 items-center gap-2 px-2 text-sm font-medium">{current}</p>;
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="h-11 max-w-full min-w-0 justify-start px-2"
            aria-label={t('shell.switchOrganization')}
            disabled={switching.isPending}
          >
            {current}
            <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>{t('shell.organization')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={organization.id}
            onValueChange={(id) => {
              if (id !== organization.id) switching.mutate(id);
            }}
          >
            {me.organizations.map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id}>
                <span className="flex flex-col">
                  <span>{option.razonSocial}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('tenant.picker.rnc', { rnc: option.rnc })}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {switching.isError && (
        <p role="alert" className="hidden truncate text-sm text-destructive sm:block">
          {errorMessage(switching.error, t('common.unexpectedError'))}
        </p>
      )}
    </div>
  );
}
