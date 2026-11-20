'use client';

import {
  DGII_ENVIRONMENTS,
  ONBOARDING_STATUSES,
  PLAN_IDS,
  type PlatformOrganization,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { Pager } from '@/components/platform/billing/billing-ui';
import { ActiveBadge, OnboardingBadge } from '@/components/platform/organization-badges';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';

export const ORGANIZATIONS_QUERY_KEY = ['platform', 'organizations'] as const;

const PAGE_SIZE = 50;

/** Which Organizations by whether they are active: the active ones, unless asked otherwise. */
type ActivityFilter = 'active' | 'inactive' | 'all';

interface Filters {
  search: string;
  plan: string;
  ambiente: string;
  onboarding: string;
  activity: ActivityFilter;
}

const NO_FILTERS: Filters = {
  search: '',
  plan: '',
  ambiente: '',
  onboarding: '',
  activity: 'active',
};

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** The Organizations that match every filter: its name, RNC or email, and the rest exactly. */
export function filterOrganizations(
  organizations: readonly PlatformOrganization[],
  filters: Filters,
): PlatformOrganization[] {
  const search = fold(filters.search.trim());
  return organizations.filter((organization) => {
    if (filters.activity === 'active' && !organization.isActive) return false;
    if (filters.activity === 'inactive' && organization.isActive) return false;
    if (filters.plan && organization.plan !== filters.plan) return false;
    if (filters.ambiente && organization.ambiente !== filters.ambiente) return false;
    if (filters.onboarding && organization.onboardingStatus !== filters.onboarding) return false;
    if (!search) return true;
    return [organization.razonSocial, organization.rnc, organization.contactEmail ?? '']
      .map(fold)
      .some((field) => field.includes(search));
  });
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        className="h-11 rounded-md border bg-background px-3 font-normal"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Every Organization, newest first, with its plan, DGII environment, onboarding and status, to be
 * found by what it is called or by any of those. The inactive ones are out of the list until asked
 * for: they are no longer customers, and would only get in the way.
 */
export function OrganizationsList() {
  const t = useTranslations('platform.organizations');
  const tCommon = useTranslations('common');
  const tPlans = useTranslations('plans.names');
  const tAmbientes = useTranslations('platform.ambientes');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState(1);
  const search = useDeferredValue(filters.search);
  const organizations = useQuery({
    queryKey: ORGANIZATIONS_QUERY_KEY,
    queryFn: platformApi.organizations,
  });

  const change = (changes: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...changes }));
    setPage(1);
  };
  const all = organizations.data?.organizations ?? [];
  const matching = filterOrganizations(all, { ...filters, search });
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const hiddenInactive =
    filters.activity === 'active' ? all.filter((organization) => !organization.isActive).length : 0;
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const anyOption = { value: '', label: t('filters.all') };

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
      {organizations.data && all.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      {all.length > 0 && (
        <div
          role="search"
          aria-label={t('filters.title')}
          className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <div className="sm:col-span-2">
            <FormField
              label={t('filters.search')}
              type="search"
              value={filters.search}
              onChange={(event) => change({ search: event.target.value })}
            />
          </div>
          <Select
            label={t('plan')}
            value={filters.plan}
            onChange={(plan) => change({ plan })}
            options={[anyOption, ...PLAN_IDS.map((value) => ({ value, label: tPlans(value) }))]}
          />
          <Select
            label={t('ambiente')}
            value={filters.ambiente}
            onChange={(ambiente) => change({ ambiente })}
            options={[
              anyOption,
              ...DGII_ENVIRONMENTS.map((value) => ({ value, label: tAmbientes(value) })),
            ]}
          />
          <Select
            label={t('onboarding')}
            value={filters.onboarding}
            onChange={(onboarding) => change({ onboarding })}
            options={[
              anyOption,
              ...ONBOARDING_STATUSES.map((value) => ({
                value,
                label: t(`onboardingStatus.${value}`),
              })),
            ]}
          />
          <Select
            label={t('status')}
            value={filters.activity}
            onChange={(activity) => change({ activity: activity as ActivityFilter })}
            options={(['active', 'inactive', 'all'] as const).map((value) => ({
              value,
              label: t(`filters.activity.${value}`),
            }))}
          />
        </div>
      )}
      {all.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          <span aria-live="polite">
            {t('filters.count', { shown: matching.length, total: all.length })}
          </span>
          {hiddenInactive > 0 && (
            <button
              type="button"
              className="text-primary-deep underline-offset-4 hover:underline"
              onClick={() => change({ activity: 'all' })}
            >
              {t('filters.hiddenInactive', { count: hiddenInactive })}
            </button>
          )}
          {filtered && (
            <button
              type="button"
              className="text-primary-deep underline-offset-4 hover:underline"
              onClick={() => {
                setFilters(NO_FILTERS);
                setPage(1);
              }}
            >
              {t('filters.clear')}
            </button>
          )}
        </p>
      )}
      {all.length > 0 && matching.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">
          {t('filters.noMatch')}
        </p>
      )}
      {matching.length > 0 && (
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
              {shown.map((organization) => (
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
      <Pager page={page} pageSize={PAGE_SIZE} total={matching.length} onPage={setPage} />
    </div>
  );
}
