'use client';

import {
  createOrganizationRequestSchema,
  type BillingInterval,
  type CreateOrganizationResponse,
  type DgiiEnvironment,
  type PlanId,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { ambienteOptions } from '@/components/platform/ambiente-options';
import { intervalFor, intervalOptions, planOptions } from '@/components/platform/plan-options';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

/**
 * Provisions an Organization in one call: the Organization, its default roles and its first admin
 * (`POST /api/platform/organizations`).
 */
export function CreateOrganizationForm() {
  const t = useTranslations('platform');
  const tAmbientes = useTranslations('platform.ambientes');
  const tPlans = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const queryClient = useQueryClient();
  const [razonSocial, setRazonSocial] = useState('');
  const [rnc, setRnc] = useState('');
  const [plan, setPlan] = useState<PlanId>('essential');
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('monthly');
  const [address, setAddress] = useState('');
  const [ambiente, setAmbiente] = useState<DgiiEnvironment>('testecf');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [created, setCreated] = useState<CreateOrganizationResponse | null>(null);
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    createOrganizationRequestSchema,
    async (request) => {
      setCreated(await platformApi.createOrganization(request));
      await queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY });
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit({
      razonSocial,
      rnc,
      plan,
      billingInterval: intervalFor(plan, billingInterval),
      address,
      ambiente,
      admin: { name: adminName, email: adminEmail },
    });
  }

  if (created) {
    const values = { name: created.organization.razonSocial, email: created.admin.email };
    return (
      <div className="flex max-w-xl flex-col gap-4 rounded-xl border bg-card p-6">
        <FormStatus>
          {created.admin.invited
            ? t('form.createdInvited', values)
            : t('form.createdExisting', values)}
        </FormStatus>
        <div className="flex flex-wrap gap-2">
          <Button asChild className="h-11">
            <Link href={`${ORGANIZATIONS_PATH}/${created.organization.id}`}>
              {created.organization.razonSocial}
            </Link>
          </Button>
          <Button asChild variant="outline" className="h-11">
            <Link href={ORGANIZATIONS_PATH}>{t('form.backToList')}</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('form.createTitle')}</h1>
        <p className="text-muted-foreground">{t('form.createDescription')}</p>
      </div>
      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-4 rounded-xl border bg-card p-6"
        noValidate
      >
        <FormField
          label={t('organizations.razonSocial')}
          value={razonSocial}
          onChange={(event) => setRazonSocial(event.target.value)}
          error={fieldErrors.razonSocial}
          required
        />
        <FormField
          label={t('organizations.rnc')}
          inputMode="numeric"
          value={rnc}
          onChange={(event) => setRnc(event.target.value)}
          error={fieldErrors.rnc}
          required
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label={t('organizations.plan')}
            value={plan}
            onChange={(event) => setPlan(event.target.value as PlanId)}
            options={planOptions(tPlans)}
            error={fieldErrors.plan}
          />
          <SelectField
            label={t('form.billingInterval')}
            value={intervalFor(plan, billingInterval)}
            onChange={(event) => setBillingInterval(event.target.value as BillingInterval)}
            options={intervalOptions(tIntervals, plan)}
            error={fieldErrors.billingInterval}
          />
        </div>
        <FormField
          label={t('organizations.address')}
          hint={t('form.addressHint')}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          error={fieldErrors.address}
          required
        />
        <SelectField
          label={t('organizations.ambiente')}
          value={ambiente}
          onChange={(event) => setAmbiente(event.target.value as DgiiEnvironment)}
          options={ambienteOptions(tAmbientes)}
          error={fieldErrors.ambiente}
        />
        <fieldset className="flex flex-col gap-4 border-t pt-4">
          <legend className="pt-4 text-sm font-semibold">{t('form.adminSection')}</legend>
          <FormField
            label={t('form.adminName')}
            autoComplete="off"
            value={adminName}
            onChange={(event) => setAdminName(event.target.value)}
            error={fieldErrors['admin.name']}
            required
          />
          <FormField
            label={t('form.adminEmail')}
            type="email"
            autoComplete="off"
            value={adminEmail}
            onChange={(event) => setAdminEmail(event.target.value)}
            error={fieldErrors['admin.email']}
            required
          />
        </fieldset>
        <Button type="submit" size="lg" className="h-11" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {pending ? t('form.creating') : t('form.create')}
        </Button>
        <FormError error={error} />
      </form>
    </div>
  );
}
