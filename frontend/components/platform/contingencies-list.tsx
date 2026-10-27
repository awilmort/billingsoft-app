'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { ContingencyDeadline } from '@/components/tenant/contingency/contingency-deadline';
import { Badge } from '@/components/ui/badge';
import { platformApi } from '@/lib/api';

/** Every Organization's contingency not yet closed, the most urgent first. */
export function ContingenciesList() {
  const t = useTranslations('platform.contingencies');
  const tContingency = useTranslations('contingency');
  const contingencies = useQuery({
    queryKey: ['platform', 'contingencies'],
    queryFn: platformApi.contingencies,
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      {!contingencies.data && (
        <QueryStatus isPending={contingencies.isPending} error={contingencies.error} />
      )}
      {contingencies.data?.contingencies.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      <ul className="flex flex-col gap-3">
        {contingencies.data?.contingencies.map((contingency) => (
          <li
            key={contingency.id}
            className="flex flex-col gap-1 rounded-xl border bg-card p-4 text-sm"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{contingency.razonSocial}</span>
              <span className="text-muted-foreground tabular-nums">RNC {contingency.rnc}</span>
              <Badge variant="warning">{tContingency(`kinds.${contingency.kind}`)}</Badge>
              <Badge>{tContingency(`statuses.${contingency.status}`)}</Badge>
            </span>
            {contingency.pendingDocuments !== undefined && (
              <span>{tContingency('pending', { count: contingency.pendingDocuments })}</span>
            )}
            <ContingencyDeadline contingency={contingency} />
          </li>
        ))}
      </ul>
    </div>
  );
}
