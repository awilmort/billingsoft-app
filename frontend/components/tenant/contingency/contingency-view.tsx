'use client';

import {
  startContingencyRequestSchema,
  type Contingency,
  type StartContingencyRequest,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { z } from 'zod';
import { FormError, FormField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { ContingencyDeadline } from '@/components/tenant/contingency/contingency-deadline';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useApiForm } from '@/lib/use-api-form';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

const CONTINGENCIES_QUERY_KEY = ['contingencies'] as const;

/** The Organization's contingency periods (implementation plan 9.1), and declaring a notified one. */
export function ContingencyView() {
  const t = useTranslations('contingency');
  const contingencies = useQuery({
    queryKey: CONTINGENCIES_QUERY_KEY,
    queryFn: api.contingencies,
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      <DeclareForm />
      {!contingencies.data && (
        <QueryStatus isPending={contingencies.isPending} error={contingencies.error} />
      )}
      {contingencies.data?.contingencies.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      <ul className="flex flex-col gap-3">
        {contingencies.data?.contingencies.map((contingency) => (
          <ContingencyItem key={contingency.id} contingency={contingency} />
        ))}
      </ul>
    </div>
  );
}

function DeclareForm() {
  const t = useTranslations('contingency');
  const queryClient = useQueryClient();
  const { form, error, submitWith, pending } = useApiForm<
    { startedOn: string; reason: string; dgiiReference: string },
    z.output<typeof startContingencyRequestSchema>
  >(startContingencyRequestSchema, {
    defaultValues: { startedOn: '', reason: '', dgiiReference: '' },
  });
  const { errors } = form.formState;

  const onSubmit = submitWith(async (request: StartContingencyRequest) => {
    await api.startContingency(request);
    form.reset();
    await queryClient.invalidateQueries({ queryKey: CONTINGENCIES_QUERY_KEY });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  });

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2"
      noValidate
    >
      <h2 className="font-semibold sm:col-span-2">{t('declareTitle')}</h2>
      <p className="text-sm text-muted-foreground sm:col-span-2">{t('declareHelp')}</p>
      <FormField
        label={t('startedOn')}
        type="date"
        {...form.register('startedOn')}
        error={errors.startedOn?.message}
        required
      />
      <FormField
        label={t('dgiiReference')}
        {...form.register('dgiiReference')}
        error={errors.dgiiReference?.message}
        required
      />
      <div className="sm:col-span-2">
        <FormField
          label={t('reason')}
          {...form.register('reason')}
          error={errors.reason?.message}
          required
        />
      </div>
      <Button type="submit" className="h-11 self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {t('declare')}
      </Button>
      <div className="sm:col-span-2">
        <FormError error={error} />
      </div>
    </form>
  );
}

function ContingencyItem({ contingency }: { contingency: Contingency }) {
  const t = useTranslations('contingency');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const advance = useSubmit(async (step: 'end' | 'regularize') => {
    await (step === 'end' ? api.endContingency : api.regularizeContingency)(contingency.id);
    await queryClient.invalidateQueries({ queryKey: CONTINGENCIES_QUERY_KEY });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  });

  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t(`kinds.${contingency.kind}`)}</span>
        <Badge variant={contingency.status === 'closed' ? 'success' : 'warning'}>
          {t(`statuses.${contingency.status}`)}
        </Badge>
      </span>
      <span className="text-muted-foreground">
        {t('since', { date: moment(contingency.startedAt, { time: true }) })}
        {contingency.endedAt &&
          ` · ${t('until', { date: moment(contingency.endedAt, { time: true }) })}`}
      </span>
      {contingency.reason && <span>{t('reasonOf', { reason: contingency.reason })}</span>}
      {contingency.dgiiReference && (
        <span>{t('referenceOf', { reference: contingency.dgiiReference })}</span>
      )}
      {contingency.pendingDocuments !== undefined && (
        <span>{t('pending', { count: contingency.pendingDocuments })}</span>
      )}
      <ContingencyDeadline contingency={contingency} />
      {contingency.kind === 'notified' && contingency.status !== 'closed' && (
        <Button
          variant="outline"
          className="h-11 self-start"
          disabled={advance.pending}
          onClick={() =>
            void advance.submit(contingency.status === 'active' ? 'end' : 'regularize')
          }
        >
          {contingency.status === 'active' ? t('end') : t('regularize')}
        </Button>
      )}
      <FormError error={advance.error} />
    </li>
  );
}
