'use client';

import {
  BILLING_INTERVALS,
  billingIntervalSchema,
  offeredPlanIdSchema,
  TRIAL_DAYS,
  type BillingInterval,
  type OfferedPlanId,
  type PlansResponse,
  type SignupResponse,
} from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { marketingApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSubmit } from '@/lib/use-submit';

/**
 * The free-trial sign-up (`POST /api/signup`): the business, the plan it will start on and its
 * administrator, who is emailed the link to choose a password. No card is asked. The pricing page
 * links here with `?plan=&interval=`; anything else starts on Esencial, monthly. The prices it
 * shows are the published ones (`catalog`).
 */
export function SignupForm({
  termsHref,
  privacyHref,
  catalog,
}: {
  termsHref: string;
  privacyHref: string;
  catalog: PlansResponse;
}) {
  const t = useTranslations('marketing.trial');
  const tPricing = useTranslations('marketing.pricing');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const params = useSearchParams();
  const [plan, setPlan] = useState<OfferedPlanId>(
    offeredPlanIdSchema.catch('essential').parse(params.get('plan')),
  );
  const [billingInterval, setBillingInterval] = useState<BillingInterval>(
    billingIntervalSchema.catch('monthly').parse(params.get('interval')),
  );
  const selected = catalog.plans.find((entry) => entry.id === plan)!.price;
  const [razonSocial, setRazonSocial] = useState('');
  const [rnc, setRnc] = useState('');
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [signedUp, setSignedUp] = useState<SignupResponse | null>(null);
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    setSignedUp(
      await marketingApi.signup({
        razonSocial,
        rnc,
        address,
        plan,
        billingInterval,
        admin: { name, email },
      }),
    );
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit();
  }

  if (signedUp) {
    return (
      <div className="rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
        <FormStatus>{t('sent', { email: signedUp.email, days: TRIAL_DAYS })}</FormStatus>
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
      noValidate
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t('plan')}
          value={plan}
          onChange={(event) => setPlan(event.target.value as OfferedPlanId)}
          options={catalog.plans.map(({ id, price }) => ({
            value: id,
            label: `${tNames(id)} · ${formatPesos(price.monthly)}${tPricing('perMonth')}`,
          }))}
          error={fieldErrors.plan}
        />
        <SelectField
          label={t('interval')}
          value={billingInterval}
          onChange={(event) => setBillingInterval(event.target.value as BillingInterval)}
          options={BILLING_INTERVALS.map((value) => ({
            value,
            label: `${tIntervals(value)} · ${formatPesos(selected[value === 'annual' ? 'annual' : 'monthly'])}`,
          }))}
          error={fieldErrors.billingInterval}
        />
      </div>
      <FormField
        label={t('razonSocial')}
        autoComplete="organization"
        value={razonSocial}
        onChange={(event) => setRazonSocial(event.target.value)}
        error={fieldErrors.razonSocial}
        required
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label={t('rnc')}
          inputMode="numeric"
          autoComplete="off"
          value={rnc}
          onChange={(event) => setRnc(event.target.value)}
          error={fieldErrors.rnc}
          required
        />
        <FormField
          label={t('address')}
          hint={t('addressHint')}
          autoComplete="street-address"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          error={fieldErrors.address}
          required
        />
      </div>
      <fieldset className="flex flex-col gap-4 border-t pt-4">
        <legend className="pt-4 text-sm font-semibold">{t('adminSection')}</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label={t('name')}
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={fieldErrors['admin.name']}
            required
          />
          <FormField
            label={t('email')}
            hint={t('emailHint')}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={fieldErrors['admin.email']}
            required
          />
        </div>
      </fieldset>
      <p className="text-sm text-muted-foreground">
        {t('terms')}{' '}
        <a href={termsHref} className="text-primary-deep underline underline-offset-4">
          {t('termsLink')}
        </a>
        {' · '}
        <a href={privacyHref} className="text-primary-deep underline underline-offset-4">
          {t('privacyLink')}
        </a>
      </p>
      <Button type="submit" size="lg" className="h-11 self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('submitting') : t('submit')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
