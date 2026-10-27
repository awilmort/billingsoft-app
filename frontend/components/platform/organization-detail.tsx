'use client';

import type {
  DgiiEnvironment,
  PlatformOrganization,
  UpdateOrganizationRequest,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { ambienteOptions } from '@/components/platform/ambiente-options';
import { ActiveBadge, OnboardingBadge } from '@/components/platform/organization-badges';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/** One Organization: its details to edit, and its activation. Never a delete (retention, §3.8). */
export function OrganizationDetail({ id }: { id: string }) {
  const tCommon = useTranslations('common');
  const t = useTranslations('platform.form');
  const organization = useQuery({
    queryKey: [...ORGANIZATIONS_QUERY_KEY, id],
    queryFn: () => platformApi.organization(id),
  });

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <Link
        href={ORGANIZATIONS_PATH}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('backToList')}
      </Link>
      {organization.isPending && (
        <Loader2
          className="size-5 animate-spin text-muted-foreground"
          aria-label={tCommon('loading')}
        />
      )}
      {organization.isError && <FormError error={organization.error} />}
      {organization.data && (
        // Keyed by the stored values, so the form restarts from them after every save.
        <OrganizationEditor
          key={JSON.stringify(organization.data.organization)}
          organization={organization.data.organization}
        />
      )}
    </div>
  );
}

function OrganizationEditor({ organization }: { organization: PlatformOrganization }) {
  const t = useTranslations('platform');
  const tAmbientes = useTranslations('platform.ambientes');
  const queryClient = useQueryClient();
  const [razonSocial, setRazonSocial] = useState(organization.razonSocial);
  const [plan, setPlan] = useState(organization.plan);
  const [address, setAddress] = useState(organization.address ?? '');
  const [ambiente, setAmbiente] = useState<DgiiEnvironment>(organization.ambiente);
  const [saved, setSaved] = useState(false);

  async function update(changes: UpdateOrganizationRequest) {
    const { organization: updated } = await platformApi.updateOrganization(
      organization.id,
      changes,
    );
    queryClient.setQueryData([...ORGANIZATIONS_QUERY_KEY, organization.id], {
      organization: updated,
    });
    await queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY, exact: true });
  }

  const save = useSubmit(async () => {
    const changes: UpdateOrganizationRequest = {
      ...(razonSocial !== organization.razonSocial && { razonSocial }),
      ...(plan !== organization.plan && { plan }),
      ...(address !== (organization.address ?? '') && { address }),
      ...(ambiente !== organization.ambiente && { ambiente }),
    };
    if (Object.keys(changes).length > 0) await update(changes);
    setSaved(true);
  });
  const toggle = useSubmit(() => update({ isActive: !organization.isActive }));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    await save.submit();
  }

  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{organization.razonSocial}</h1>
        <div className="flex flex-wrap gap-2">
          <ActiveBadge isActive={organization.isActive} />
          <OnboardingBadge status={organization.onboardingStatus} />
        </div>
      </div>

      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-4 rounded-xl border bg-card p-6"
        noValidate
      >
        <h2 className="font-semibold">{t('form.editTitle')}</h2>
        <FormField
          label={t('organizations.razonSocial')}
          value={razonSocial}
          onChange={(event) => setRazonSocial(event.target.value)}
          error={save.fieldErrors.razonSocial}
          required
        />
        <FormField
          label={t('organizations.rnc')}
          value={organization.rnc}
          hint={t('form.rncFixed')}
          readOnly
        />
        <FormField
          label={t('organizations.plan')}
          value={plan}
          onChange={(event) => setPlan(event.target.value)}
          error={save.fieldErrors.plan}
          required
        />
        <FormField
          label={t('organizations.address')}
          hint={t('form.addressHint')}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          error={save.fieldErrors.address}
          required
        />
        <SelectField
          label={t('organizations.ambiente')}
          value={ambiente}
          onChange={(event) => setAmbiente(event.target.value as DgiiEnvironment)}
          options={ambienteOptions(tAmbientes)}
          error={save.fieldErrors.ambiente}
        />
        <Button type="submit" className="h-11 self-start" disabled={save.pending}>
          {save.pending && <Loader2 className="animate-spin" aria-hidden />}
          {save.pending ? t('form.saving') : t('form.save')}
        </Button>
        {saved && <FormStatus>{t('form.saved')}</FormStatus>}
        <FormError error={save.error} />
      </form>

      <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
        <h2 className="font-semibold">{t('form.statusTitle')}</h2>
        {!organization.isActive && <p className="text-sm">{t('form.deactivated')}</p>}
        <p className="text-sm text-muted-foreground">{t('form.deactivateHint')}</p>
        <Button
          variant={organization.isActive ? 'destructive' : 'default'}
          className="h-11 self-start"
          onClick={() => void toggle.submit()}
          disabled={toggle.pending}
        >
          {organization.isActive ? t('form.deactivate') : t('form.reactivate')}
        </Button>
        <FormError error={toggle.error} />
      </section>
    </>
  );
}
