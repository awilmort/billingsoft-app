'use client';

import {
  customerRequestSchema,
  CUSTOMER_STATUSES,
  type Customer,
  type CustomerStatus,
} from '@billingsoft/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Plus, Search, UserCheck, UserX } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { Pager } from '@/components/shell/pager';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { CUSTOMERS_PATH } from '@/lib/tenant-routes';
import { useApiForm } from '@/lib/use-api-form';
import { useSubmit } from '@/lib/use-submit';

export const CUSTOMERS_QUERY_KEY = ['customers'] as const;

/** Which customers the list shows: one status, or every customer. */
type StatusFilter = CustomerStatus | 'all';

/**
 * The Organization's customers, by name, a page at a time, each linking to its details: the active
 * ones unless asked otherwise, searched by name, RNC, ID or e-mail.
 */
export function CustomersList() {
  const t = useTranslations('tenant.customers');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<StatusFilter>('active');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const query = { page, status: status === 'all' ? undefined : status, q: q || undefined };
  const customers = useQuery({
    queryKey: [...CUSTOMERS_QUERY_KEY, 'list', query],
    queryFn: () => api.customers(query),
    placeholderData: keepPreviousData,
  });

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQ(search.trim());
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        action={
          <Button asChild className="h-11">
            <Link href={`${CUSTOMERS_PATH}/nuevo`}>
              <Plus aria-hidden />
              {t('new')}
            </Link>
          </Button>
        }
      />
      <form onSubmit={onSearch} className="flex flex-wrap items-end gap-3" role="search">
        <div className="w-full sm:w-48">
          <SelectField
            label={t('statusFilter')}
            value={status}
            onChange={(event) => {
              setPage(1);
              setStatus(event.target.value as StatusFilter);
            }}
            options={[...CUSTOMER_STATUSES, 'all' as const].map((value) => ({
              value,
              label: t(`statuses.${value}`),
            }))}
          />
        </div>
        <div className="min-w-0 flex-1">
          <FormField
            label={t('search')}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={100}
          />
        </div>
        <Button type="submit" variant="outline" className="h-11">
          <Search aria-hidden />
          {t('searchAction')}
        </Button>
      </form>
      {!customers.data && <QueryStatus isPending={customers.isPending} error={customers.error} />}
      {customers.data?.total === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">
          {q || status !== 'active' ? t('noMatches') : t('empty')}
        </p>
      )}
      {!!customers.data?.customers.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('name')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('identification')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('email')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {customers.data.customers.map((customer) => (
                <tr key={customer.id}>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`${CUSTOMERS_PATH}/${customer.id}`}
                        className="font-medium text-primary-deep underline-offset-4 hover:underline"
                      >
                        {customer.name}
                      </Link>
                      {!customer.isActive && <Badge>{t('inactive')}</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-3 tabular-nums">{customer.rnc ?? customer.foreignId}</td>
                  <td className="px-4 py-3">{customer.email}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {customers.data && (
        <Pager
          page={page}
          pageSize={customers.data.pageSize}
          total={customers.data.total}
          onPage={setPage}
        />
      )}
    </div>
  );
}

/** One customer: its details to correct, and deactivating or reactivating it. */
export function CustomerDetail({ id }: { id: string }) {
  const customer = useQuery({
    queryKey: [...CUSTOMERS_QUERY_KEY, id],
    queryFn: () => api.customer(id),
  });
  if (!customer.data) {
    return <QueryStatus isPending={customer.isPending} error={customer.error} />;
  }
  // Keyed by the stored values, so the form restarts from them after every save.
  return (
    <CustomerForm key={JSON.stringify(customer.data.customer)} customer={customer.data.customer} />
  );
}

/** How a customer is identified to DGII: by RNC or cédula, by a foreign ID, or not at all. */
const ID_KINDS = ['rnc', 'foreignId', 'none'] as const;
type IdKind = (typeof ID_KINDS)[number];

interface CustomerValues {
  name: string;
  rnc: string;
  foreignId: string;
  email: string;
  address: string;
}

/**
 * A customer's details: a new one (then back to the list), or `customer`, whose details are
 * replaced whole on save. Changing a customer never changes documents already issued to it.
 */
export function CustomerForm({ customer }: { customer?: Customer }) {
  const t = useTranslations('tenant.customers');
  const router = useRouter();
  const queryClient = useQueryClient();
  const [idKind, setIdKind] = useState<IdKind>(
    customer?.rnc ? 'rnc' : customer?.foreignId ? 'foreignId' : 'none',
  );
  const [saved, setSaved] = useState(false);
  const { form, error, submitWith, pending } = useApiForm<
    CustomerValues,
    z.output<typeof customerRequestSchema>
  >(customerRequestSchema, {
    defaultValues: {
      name: customer?.name ?? '',
      rnc: customer?.rnc ?? '',
      foreignId: customer?.foreignId ?? '',
      email: customer?.email ?? '',
      address: customer?.address ?? '',
    },
    // The identification not chosen is not sent: the customer has none of that kind.
    shouldUnregister: true,
  });
  const { errors } = form.formState;

  const onSubmit = submitWith(async (request) => {
    setSaved(false);
    if (customer) {
      const updated = await api.updateCustomer(customer.id, request);
      queryClient.setQueryData([...CUSTOMERS_QUERY_KEY, customer.id], updated);
    } else {
      await api.createCustomer(request);
    }
    await queryClient.invalidateQueries({ queryKey: [...CUSTOMERS_QUERY_KEY, 'list'] });
    if (customer) setSaved(true);
    else router.push(CUSTOMERS_PATH);
  });

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <Link
        href={CUSTOMERS_PATH}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('backToList')}
      </Link>
      <div className="flex flex-col gap-2">
        <PageHeader title={customer ? customer.name : t('createTitle')} />
        {customer && !customer.isActive && <Badge>{t('inactive')}</Badge>}
      </div>
      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-4 rounded-xl border bg-card p-6"
        noValidate
      >
        {customer && <h2 className="font-semibold">{t('editTitle')}</h2>}
        <FormField
          label={t('name')}
          {...form.register('name')}
          error={errors.name?.message}
          required
        />
        <SelectField
          label={t('identification')}
          value={idKind}
          onChange={(event) => setIdKind(event.target.value as IdKind)}
          options={ID_KINDS.map((value) => ({ value, label: t(`idKinds.${value}`) }))}
        />
        {idKind === 'rnc' && (
          <FormField
            label={t('rnc')}
            inputMode="numeric"
            hint={t('rncHint')}
            {...form.register('rnc')}
            error={errors.rnc?.message}
          />
        )}
        {idKind === 'foreignId' && (
          <FormField
            label={t('foreignId')}
            hint={t('foreignIdHint')}
            maxLength={20}
            {...form.register('foreignId')}
            error={errors.foreignId?.message}
          />
        )}
        <FormField
          label={t('email')}
          type="email"
          hint={t('optionalHint')}
          {...form.register('email')}
          error={errors.email?.message}
        />
        <FormField
          label={t('address')}
          hint={t('optionalHint')}
          {...form.register('address')}
          error={errors.address?.message}
        />
        <Button type="submit" className="h-11 self-start" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {pending ? t('saving') : t('save')}
        </Button>
        {saved && <FormStatus>{t('saved')}</FormStatus>}
        <FormError error={error} />
      </form>
      {customer && <CustomerStatusSection customer={customer} />}
    </div>
  );
}

/**
 * Deactivating a customer (nothing new is issued to it; its documents stay as they are), or
 * reactivating it.
 */
function CustomerStatusSection({ customer }: { customer: Customer }) {
  const t = useTranslations('tenant.customers');
  const queryClient = useQueryClient();
  const toggle = useSubmit(async () => {
    const updated = await api.setCustomerActive(customer.id, !customer.isActive);
    queryClient.setQueryData([...CUSTOMERS_QUERY_KEY, customer.id], updated);
    await queryClient.invalidateQueries({ queryKey: [...CUSTOMERS_QUERY_KEY, 'list'] });
  });

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('statusTitle')}</h2>
      <p className="text-sm text-muted-foreground">
        {customer.isActive ? t('deactivateDescription') : t('reactivateDescription')}
      </p>
      <Button
        variant="outline"
        className="h-11 self-start"
        disabled={toggle.pending}
        onClick={() => void toggle.submit()}
      >
        {toggle.pending ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : customer.isActive ? (
          <UserX aria-hidden />
        ) : (
          <UserCheck aria-hidden />
        )}
        {customer.isActive ? t('deactivate') : t('reactivate')}
      </Button>
      <FormError error={toggle.error} />
    </section>
  );
}
