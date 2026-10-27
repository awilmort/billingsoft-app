'use client';

import type { Customer, CustomerStatus } from '@billingsoft/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormField, SelectField } from '@/components/auth/form-parts';
import { CUSTOMERS_QUERY_KEY } from '@/components/tenant/billing/customers';
import { Can } from '@/components/tenant/can';
import { api } from '@/lib/api';
import { CUSTOMERS_PATH } from '@/lib/tenant-routes';
import { useDebouncedValue } from '@/lib/use-debounced-value';

/** How long typing must pause before the picker searches. */
export const CUSTOMER_SEARCH_DELAY_MS = 300;

/** A customer as a choice: its name, its identification, and whether it is inactive. */
export function useCustomerLabel() {
  const t = useTranslations('tenant.customerPicker');
  return (customer: Customer) => {
    const id = customer.rnc ? `RNC ${customer.rnc}` : customer.foreignId;
    const label = id ? `${customer.name} · ${id}` : customer.name;
    return customer.isActive ? label : `${label} (${t('inactive')})`;
  };
}

/**
 * Chooses one of the Organization's customers (`value`, its id; empty for none): typing narrows
 * them by name, RNC, ID or e-mail, then one is picked from the matches. Native controls, so it
 * works the same on every phone. Offers only customers of `status`, when given.
 */
export function CustomerPicker({
  label,
  noneLabel,
  value,
  onChange,
  status,
  error,
  hint,
}: {
  label: string;
  /** The choice of no customer. */
  noneLabel: string;
  value: string;
  onChange: (id: string) => void;
  status?: CustomerStatus;
  error?: string;
  hint?: string;
}) {
  const t = useTranslations('tenant.customerPicker');
  const customerLabel = useCustomerLabel();
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search.trim(), CUSTOMER_SEARCH_DELAY_MS);
  // The customer chosen stays a choice while a search shows others.
  const [chosen, setChosen] = useState<Customer>();
  const customers = useQuery({
    queryKey: [...CUSTOMERS_QUERY_KEY, 'list', { page: 1, status, q }],
    queryFn: () => api.customers({ page: 1, status, q: q || undefined }),
    placeholderData: keepPreviousData,
  });

  const found = customers.data?.customers ?? [];
  const options =
    chosen && chosen.id === value && !found.some((customer) => customer.id === chosen.id)
      ? [chosen, ...found]
      : found;
  const total = customers.data?.total ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <FormField
        label={t('search')}
        type="search"
        value={search}
        maxLength={100}
        onChange={(event) => setSearch(event.target.value)}
        // Searching is not submitting the form it sits in.
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      <SelectField
        label={label}
        value={value}
        onChange={(event) => {
          setChosen(options.find((customer) => customer.id === event.target.value));
          onChange(event.target.value);
        }}
        options={[
          { value: '', label: noneLabel },
          ...options.map((customer) => ({ value: customer.id, label: customerLabel(customer) })),
        ]}
        error={error}
      />
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      {customers.data && total > customers.data.pageSize && (
        <p className="text-sm text-muted-foreground">
          {t('narrow', { shown: customers.data.pageSize, total })}
        </p>
      )}
      {customers.data && total === 0 && (
        <p className="text-sm text-muted-foreground">
          {q ? t('noMatches') : t('none')}{' '}
          <Can permission="billing.customers.manage">
            <Link
              href={`${CUSTOMERS_PATH}/nuevo`}
              className="text-primary-deep underline-offset-4 hover:underline"
            >
              {t('newCustomer')}
            </Link>
          </Can>
        </p>
      )}
    </div>
  );
}
