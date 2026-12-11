'use client';

import {
  DEFAULT_MONTHLY_PRICES,
  PARTNER_CUSTOMER_DISCOUNT_PERCENT,
  PARTNER_PLAN_ID,
  type BillingInterval,
  type DgiiEnvironment,
  type PlanId,
  type PlatformOrganization,
  type UpdateOrganizationRequest,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { ambienteOptions } from '@/components/platform/ambiente-options';
import { intervalFor, intervalOptions, planOptions } from '@/components/platform/plan-options';
import { PartnerStatementSection } from '@/components/subscription/partner-statement';
import { SubscriptionSummary } from '@/components/subscription/subscription-summary';
import { ActiveBadge, OnboardingBadge } from '@/components/platform/organization-badges';
import { BILLING_QUERY_KEY } from '@/components/platform/billing/billing-ui';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { AccountLockSection } from '@/components/platform/account-lock';
import { CustomContractSection } from '@/components/platform/custom-contract';
import { PlanDiscountSection } from '@/components/platform/plan-discount';
import { ORGANIZATIONS_PATH, organizationCertificationPath } from '@/lib/platform-routes';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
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
  const tPlans = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const tSubscription = useTranslations('subscription');
  const usage = useQuery({
    queryKey: [...ORGANIZATIONS_QUERY_KEY, organization.id, 'subscription'],
    queryFn: () => platformApi.organizationSubscription(organization.id),
  });
  // The Partner plan's fee as the price list has it now (the one an operator edits).
  const prices = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'plans'],
    queryFn: platformApi.billingPlans,
    enabled: organization.plan === PARTNER_PLAN_ID,
  });
  const partnerFee =
    prices.data?.plans.find((plan) => plan.plan === PARTNER_PLAN_ID)?.monthlyPrice ??
    DEFAULT_MONTHLY_PRICES.partner;
  const queryClient = useQueryClient();
  const [razonSocial, setRazonSocial] = useState(organization.razonSocial);
  const [rnc, setRnc] = useState(organization.rnc);
  const [plan, setPlan] = useState<PlanId>(organization.plan);
  const [billingInterval, setBillingInterval] = useState<BillingInterval>(
    organization.billingInterval,
  );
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
    await queryClient.invalidateQueries({
      queryKey: [...ORGANIZATIONS_QUERY_KEY, organization.id, 'subscription'],
    });
    await queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY, exact: true });
  }

  const save = useSubmit(async () => {
    const changes: UpdateOrganizationRequest = {
      ...(razonSocial !== organization.razonSocial && { razonSocial }),
      ...(plan !== organization.plan && { plan }),
      ...(intervalFor(plan, billingInterval) !== organization.billingInterval && {
        billingInterval: intervalFor(plan, billingInterval),
      }),
      ...(address !== (organization.address ?? '') && { address }),
      // Changing the RNC sets the environment itself (back to testecf), so it is not sent with it.
      ...(rnc !== organization.rnc && { rnc }),
      ...(rnc === organization.rnc && ambiente !== organization.ambiente && { ambiente }),
    };
    if (Object.keys(changes).length > 0) await update(changes);
    setSaved(true);
  });
  const toggle = useSubmit(() => update({ isActive: !organization.isActive }));
  const endTrial = useSubmit(() => update({ trialEndsAt: null }));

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
        <Link
          href={organizationCertificationPath(organization.id)}
          className="w-fit text-sm text-primary-deep underline underline-offset-4"
        >
          {t('form.certificationLink')}
        </Link>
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
          value={rnc}
          onChange={(event) => setRnc(event.target.value)}
          hint={t('form.rncHint')}
          error={save.fieldErrors.rnc}
          inputMode="numeric"
          required
        />
        <FormField
          label={t('organizations.ownerEmail')}
          value={organization.ownerEmail ?? '—'}
          readOnly
        />
        <FormField
          label={t('organizations.contactEmail')}
          value={organization.contactEmail ?? '—'}
          hint={t('organizations.contactEmailHelp')}
          readOnly
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label={t('organizations.plan')}
            value={plan}
            onChange={(event) => setPlan(event.target.value as PlanId)}
            options={planOptions(tPlans)}
            error={save.fieldErrors.plan}
          />
          <SelectField
            label={t('form.billingInterval')}
            value={intervalFor(plan, billingInterval)}
            onChange={(event) => setBillingInterval(event.target.value as BillingInterval)}
            options={intervalOptions(tIntervals, plan)}
            error={save.fieldErrors.billingInterval}
          />
        </div>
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
        <h2 className="font-semibold">{tSubscription('title')}</h2>
        {usage.data && <SubscriptionSummary subscription={usage.data.subscription} showAmounts />}
        <FormError error={usage.error} />
        {organization.trialEndsAt && (
          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-sm font-medium">{t('form.trialTitle')}</h3>
            <p className="text-sm text-muted-foreground">{t('form.trialHint')}</p>
            <Button
              variant="outline"
              className="h-11 self-start"
              onClick={() => void endTrial.submit()}
              disabled={endTrial.pending}
            >
              {t('form.endTrial')}
            </Button>
            <FormError error={endTrial.error} />
          </div>
        )}
      </section>

      <PlanDiscountSection organization={organization} onChange={update} />

      <CustomContractSection organization={organization} onChange={update} />
      <AccountLockSection organization={organization} />

      {organization.plan === PARTNER_PLAN_ID && (
        <PartnerStatementSection
          queryKey={[...ORGANIZATIONS_QUERY_KEY, organization.id, 'statement']}
          queryFn={() => platformApi.partnerStatement(organization.id)}
        />
      )}

      {/* A partner's own customer is never a partner: it has nothing to say here. */}
      {!organization.partnerId && (
        <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
          <h2 className="font-semibold">{t('form.partnerTitle')}</h2>
          <p className="text-sm text-muted-foreground">
            {organization.plan === PARTNER_PLAN_ID
              ? t('form.partnerPlan', {
                  fee: formatPesos(partnerFee),
                  discount: PARTNER_CUSTOMER_DISCOUNT_PERCENT,
                })
              : t('form.partnerHint')}
          </p>
        </section>
      )}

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
