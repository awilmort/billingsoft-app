'use client';

import {
  BILLING_INTERVALS,
  billingIntervalSchema,
  offeredPlanIdSchema,
  signupRequestSchema,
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
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { Button } from '@/components/ui/button';
import { marketingApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useTurnstile } from '@/lib/use-turnstile';

/**
 * The free-trial sign-up (`POST /api/signup`): the business, the plan it will start on and its
 * administrator, who is emailed the link to choose a password. No card is asked. The pricing page
 * links here with `?plan=&interval=`; anything else starts on Esencial, monthly. The prices it
 * shows are the published ones (`catalog`).
 *
 * Checked in the browser with the API's own schema before anything is sent, and behind a Cloudflare
 * Turnstile widget (bots cannot open trials).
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
  const [accepted, setAccepted] = useState(false);
  const [signedUp, setSignedUp] = useState<SignupResponse | null>(null);
  // Destructured: `mount` is a ref, and the rest is plain state.
  const { mount, token, reset, enabled, ready } = useTurnstile('signup');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    signupRequestSchema,
    async (request) => {
      setSignedUp(await marketingApi.signup(request));
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accepted) return;
    await submit({
      razonSocial,
      rnc,
      address,
      plan,
      billingInterval,
      acceptTerms: accepted,
      admin: { name, email },
      turnstileToken: token,
    });
    reset(); // a proof works once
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
      <TermsCheckbox
        checked={accepted}
        onChange={setAccepted}
        disabled={pending}
        label={t('acceptTerms', { days: TRIAL_DAYS })}
      />
      <p className="text-sm text-muted-foreground">
        <a href={termsHref} className="text-primary-deep underline underline-offset-4">
          {t('termsLink')}
        </a>
        {' · '}
        <a href={privacyHref} className="text-primary-deep underline underline-offset-4">
          {t('privacyLink')}
        </a>
      </p>
      {enabled && <div ref={mount} />}
      <Button
        type="submit"
        size="lg"
        className="h-11 self-start"
        disabled={pending || !accepted || !ready}
      >
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('submitting') : t('submit')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
