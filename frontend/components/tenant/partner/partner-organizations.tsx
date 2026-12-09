'use client';

import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { PageHeader } from '@/components/shell/page-header';
import { Pager } from '@/components/shell/pager';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api';

/**
 * The Organizations a partner manages for its customers (the ones it adds through the API), a page
 * at a time, with where each stands: its plan, its digital certificate and its DGII certification.
 * Read-only: the partner provisions and changes them through the API, and this is the directory it
 * checks them in. The money (what the partner owes for them) is the subscription's statement.
 */
export function PartnerOrganizations() {
  const t = useTranslations('tenant.partnerOrganizations');
  const tPlans = useTranslations('plans.names');
  const [page, setPage] = useState(1);
  const organizations = useQuery({
    queryKey: ['partner-organizations', page],
    queryFn: () => api.partnerOrganizations(page),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      {!organizations.data && (
        <QueryStatus isPending={organizations.isPending} error={organizations.error} />
      )}
      {organizations.data?.total === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      {!!organizations.data?.organizations.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                {(['organization', 'plan', 'certificate', 'certification', 'status'] as const).map(
                  (column) => (
                    <th key={column} scope="col" className="px-4 py-3 font-medium">
                      {t(`columns.${column}`)}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y">
              {organizations.data.organizations.map((organization) => (
                <tr key={organization.id}>
                  <td className="px-4 py-3">
                    <span className="font-medium">{organization.razonSocial}</span>
                    <span className="block text-xs text-muted-foreground tabular-nums">
                      {organization.rnc}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {organization.externalRef}
                    </span>
                    {organization.sandbox && <Badge variant="warning">{t('sandbox')}</Badge>}
                  </td>
                  <td className="px-4 py-3">{tPlans(organization.plan)}</td>
                  <td className="px-4 py-3">
                    {t(`certificateStates.${organization.certificate}`)}
                  </td>
                  <td className="px-4 py-3">
                    {t(`certificationStatuses.${organization.process.status}`)}
                  </td>
                  <td className="px-4 py-3">
                    {organization.isActive ? t('active') : <Badge>{t('inactive')}</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {organizations.data && (
        <Pager
          page={page}
          pageSize={organizations.data.pageSize}
          total={organizations.data.total}
          onPage={setPage}
        />
      )}
    </div>
  );
}
