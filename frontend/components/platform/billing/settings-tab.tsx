'use client';

import {
  LINE_TAXES,
  type BillingSettings,
  type BillingSettingsResponse,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField, TextAreaField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY, useRefreshBilling } from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/** How charges are taxed and due, who hears of an e-CF that fails, and how Organizations pay. */
export function SettingsTab() {
  const settings = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'settings'],
    queryFn: platformApi.billingSettings,
  });
  if (settings.isError) return <FormError error={settings.error} />;
  if (!settings.data) {
    return <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />;
  }
  // Keyed by what is stored, so the form restarts from it after every save.
  return <SettingsForm key={JSON.stringify(settings.data.settings)} data={settings.data} />;
}

function SettingsForm({ data }: { data: BillingSettingsResponse }) {
  const t = useTranslations('platform.billing.settings');
  const tCommon = useTranslations('platform.billing.common');
  const tTaxes = useTranslations('ecf.taxes');
  const refresh = useRefreshBilling();
  const [form, setForm] = useState<BillingSettings>(data.settings);
  const [saved, setSaved] = useState(false);
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    setSaved(false);
    await platformApi.saveBillingSettings(form);
    await refresh();
    setSaved(true);
  });
  const { issuer } = data;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <form
        className="flex flex-col gap-5 rounded-xl border bg-card p-6"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void submit();
        }}
        noValidate
      >
        <SelectField
          label={t('tax')}
          value={form.tax}
          onChange={(event) =>
            setForm({ ...form, tax: event.target.value as BillingSettings['tax'] })
          }
          options={LINE_TAXES.map((value) => ({ value, label: tTaxes(value) }))}
          error={fieldErrors.tax}
        />
        <p className="-mt-3 text-sm text-muted-foreground">{t('taxHelp')}</p>
        <FormField
          label={t('dueDays')}
          type="number"
          inputMode="numeric"
          min="0"
          max="90"
          value={String(form.dueDays)}
          onChange={(event) => setForm({ ...form, dueDays: Number(event.target.value) })}
          error={fieldErrors.dueDays}
        />
        <FormField
          label={t('notifyEmail')}
          type="email"
          hint={t('notifyHelp')}
          value={form.notifyEmail}
          onChange={(event) => setForm({ ...form, notifyEmail: event.target.value })}
          error={fieldErrors.notifyEmail}
        />
        <TextAreaField
          label={t('instructions')}
          hint={t('instructionsHelp')}
          rows={4}
          maxLength={2000}
          value={form.paymentInstructions}
          onChange={(event) => setForm({ ...form, paymentInstructions: event.target.value })}
          error={fieldErrors.paymentInstructions}
        />
        <p className="text-sm text-muted-foreground">{t('ecfNote')}</p>
        <FormError error={error} />
        {saved && (
          <p role="status" className="text-sm text-success">
            {t('saved')}
          </p>
        )}
        <div>
          <Button type="submit" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            {pending ? tCommon('saving') : tCommon('save')}
          </Button>
        </div>
      </form>

      <section
        aria-labelledby="issuer"
        className="flex flex-col gap-2 rounded-xl border bg-card p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="issuer" className="font-semibold">
            {t('issuer.title')}
          </h2>
          <Badge variant={issuer.state === 'ready' ? 'success' : 'warning'}>
            {t(`issuer.states.${issuer.state}`)}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">{t('issuer.description')}</p>
        {issuer.organization && (
          <p className="text-sm font-medium">
            {issuer.organization.razonSocial}
            {issuer.rnc && (
              <span className="font-normal text-muted-foreground">
                {' '}
                · {t('issuer.rnc', { rnc: issuer.rnc })}
              </span>
            )}
          </p>
        )}
        <p className="text-sm">{t(`issuer.help.${issuer.state}`)}</p>
      </section>
    </div>
  );
}
