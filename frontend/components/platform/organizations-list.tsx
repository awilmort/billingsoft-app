'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { ActiveBadge, OnboardingBadge } from '@/components/platform/organization-badges';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';

export const ORGANIZATIONS_QUERY_KEY = ['platform', 'organizations'] as const;

/** Every Organization, newest first, with its plan, DGII environment, onboarding and status. */
export function OrganizationsList() {
  const t = useTranslations('platform.organizations');
  const tCommon = useTranslations('common');
  const tPlans = useTranslations('plans.names');
  const organizations = useQuery({
    queryKey: ORGANIZATIONS_QUERY_KEY,
    queryFn: platformApi.organizations,
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-muted-foreground">{t('description')}</p>
        </div>
        <Button asChild className="h-11">
          <Link href={`${ORGANIZATIONS_PATH}/nueva`}>
            <Plus aria-hidden />
            {t('new')}
          </Link>
        </Button>
      </div>

      {organizations.isPending && (
        <Loader2
          className="size-5 animate-spin text-muted-foreground"
          aria-label={tCommon('loading')}
        />
      )}
      {organizations.isError && <FormError error={organizations.error} />}
      {organizations.data?.organizations.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      {!!organizations.data?.organizations.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 border-b bg-card text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('razonSocial')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('rnc')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('email')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('plan')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('ambiente')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('onboarding')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('status')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {organizations.data.organizations.map((organization) => (
                <tr key={organization.id}>
                  <td className="px-4 py-3">
                    <Link
                      href={`${ORGANIZATIONS_PATH}/${organization.id}`}
                      className="font-medium text-primary-deep underline-offset-4 hover:underline"
                    >
                      {organization.razonSocial}
                    </Link>
                  </td>
                  <td className="px-4 py-3 tabular-nums">{organization.rnc}</td>
                  <td className="px-4 py-3">{organization.contactEmail ?? '—'}</td>
                  <td className="px-4 py-3">{tPlans(organization.plan)}</td>
                  <td className="px-4 py-3">
                    <code className="text-xs">{organization.ambiente}</code>
                  </td>
                  <td className="px-4 py-3">
                    <OnboardingBadge status={organization.onboardingStatus} />
                  </td>
                  <td className="px-4 py-3">
                    <ActiveBadge isActive={organization.isActive} />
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
