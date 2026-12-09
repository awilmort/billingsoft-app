'use client';

import {
  LINE_TAXES,
  MAX_FEES,
  updateOrganizationSettingsRequestSchema,
  type LineTax,
  type OrganizationSettings,
  type UpdateOrganizationSettingsRequest,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormProvider, useFieldArray } from 'react-hook-form';
import type { z } from 'zod';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import {
  AdjustmentRow,
  BLANK_ADJUSTMENT,
  type AdjustmentValues,
} from '@/components/tenant/billing/document-charges';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useApiForm } from '@/lib/use-api-form';

interface SettingsValues {
  razonSocial: string;
  tradeName: string;
  address: string;
  email: string;
  defaultTax: LineTax;
  pricesIncludeTax: boolean;
  legalTip: boolean;
  fees: AdjustmentValues[];
}

/** The Organization's business details, as DGII prints and requires them, and its defaults. */
export function OrganizationSettingsView() {
  const settings = useQuery({ queryKey: ['organization'], queryFn: api.organizationSettings });
  if (!settings.data) return <QueryStatus isPending={settings.isPending} error={settings.error} />;
  // Keyed by the stored values, so the form restarts from them after every save.
  const { organization } = settings.data;
  return <SettingsForm key={JSON.stringify(organization)} organization={organization} />;
}

function SettingsForm({ organization }: { organization: OrganizationSettings }) {
  const t = useTranslations('tenant.settings');
  const tEcf = useTranslations('ecf.taxes');
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(false);
  const { form, error, submitWith, pending } = useApiForm<
    SettingsValues,
    z.output<typeof updateOrganizationSettingsRequestSchema>
  >(updateOrganizationSettingsRequestSchema, {
    defaultValues: {
      razonSocial: organization.razonSocial,
      tradeName: organization.tradeName ?? '',
      address: organization.address ?? '',
      email: organization.email ?? '',
      defaultTax: organization.defaultTax,
      pricesIncludeTax: organization.pricesIncludeTax,
      legalTip: organization.legalTip,
      fees: organization.fees,
    },
  });
  const { errors } = form.formState;
  const fees = useFieldArray({ control: form.control, name: 'fees' });

  const onSubmit = submitWith(async (request: UpdateOrganizationSettingsRequest) => {
    setSaved(false);
    queryClient.setQueryData(['organization'], await api.updateOrganizationSettings(request));
    // The session carries the default tax new lines start with.
    await queryClient.invalidateQueries({ queryKey: ['me'] });
    setSaved(true);
  });

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-4 rounded-xl border bg-card p-6"
        noValidate
      >
        <FormField label={t('rnc')} value={organization.rnc} readOnly hint={t('rncHint')} />
        <FormField
          label={t('razonSocial')}
          {...form.register('razonSocial')}
          error={errors.razonSocial?.message}
          required
        />
        <FormField
          label={t('tradeName')}
          hint={t('optionalHint')}
          {...form.register('tradeName')}
          error={errors.tradeName?.message}
        />
        <FormField
          label={t('address')}
          hint={t('addressHint')}
          {...form.register('address')}
          error={errors.address?.message}
          required
        />
        <FormField
          label={t('email')}
          type="email"
          hint={t('optionalHint')}
          {...form.register('email')}
          error={errors.email?.message}
        />
        <SelectField
          label={t('defaultTax')}
          {...form.register('defaultTax')}
          options={LINE_TAXES.map((value) => ({ value, label: tEcf(value) }))}
          error={errors.defaultTax?.message}
        />
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">{t('documentDefaults')}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" {...form.register('pricesIncludeTax')} />
            {t('pricesIncludeTax')}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" {...form.register('legalTip')} />
            <span>
              {t('legalTip')}
              <span className="block text-muted-foreground">{t('legalTipHelp')}</span>
            </span>
          </label>
        </fieldset>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">{t('fees')}</legend>
          <p className="text-sm text-muted-foreground">{t('feesHelp')}</p>
          <FormProvider {...form}>
            {fees.fields.map((field, index) => (
              <AdjustmentRow
                key={field.id}
                list="fees"
                index={index}
                onRemove={() => fees.remove(index)}
              />
            ))}
          </FormProvider>
          {fees.fields.length < MAX_FEES && (
            <Button
              type="button"
              variant="outline"
              className="h-11 self-start"
              onClick={() => fees.append(BLANK_ADJUSTMENT)}
            >
              <Plus aria-hidden />
              {t('addFee')}
            </Button>
          )}
        </fieldset>
        <Button type="submit" className="h-11 self-start" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {pending ? t('saving') : t('save')}
        </Button>
        {saved && <FormStatus>{t('saved')}</FormStatus>}
        <FormError error={error} />
      </form>
    </div>
  );
}
