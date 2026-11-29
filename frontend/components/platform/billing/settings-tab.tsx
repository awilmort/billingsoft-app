'use client';

import {
  LINE_TAXES,
  type BillingSettings,
  type BillingSettingsResponse,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField, TextAreaField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY, useRefreshBilling } from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';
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
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <SettingsForm key={JSON.stringify(settings.data.settings)} data={settings.data} />
      <CollectionSection />
    </div>
  );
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
    <>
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
        <FormField
          label={t('receiptPhone')}
          hint={t('receiptPhoneHelp')}
          type="tel"
          maxLength={30}
          value={form.receiptPhone}
          onChange={(event) => setForm({ ...form, receiptPhone: event.target.value })}
          error={fieldErrors.receiptPhone}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label={t('cardFeePercent')}
            type="number"
            inputMode="decimal"
            min="0"
            max="20"
            step="0.01"
            value={String(form.cardFeePercent)}
            onChange={(event) => setForm({ ...form, cardFeePercent: Number(event.target.value) })}
            error={fieldErrors.cardFeePercent}
          />
          <FormField
            label={t('cardFeeFixed')}
            type="number"
            inputMode="decimal"
            min="0"
            max="1000"
            step="0.01"
            value={String(form.cardFeeFixed)}
            onChange={(event) => setForm({ ...form, cardFeeFixed: Number(event.target.value) })}
            error={fieldErrors.cardFeeFixed}
          />
        </div>
        <p className="-mt-3 text-sm text-muted-foreground">{t('cardFeeHelp')}</p>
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
    </>
  );
}

/** HandyPay: whether it is on, what its daily check found, and the events that need a person. */
function CollectionSection() {
  const t = useTranslations('platform.billing.settings.handypay');
  const health = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'collections', 'health'],
    queryFn: platformApi.collectionHealth,
  });
  const events = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'collections', 'events'],
    queryFn: platformApi.collectionEvents,
  });
  const moment = useMoment();
  const data = health.data;

  return (
    <section
      aria-labelledby="handypay"
      className="flex flex-col gap-3 rounded-xl border bg-card p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="handypay" className="font-semibold">
          {t('title')}
        </h2>
        {data?.mode && (
          <Badge variant={data.mode === 'live' ? 'success' : 'warning'}>
            {t(`mode.${data.mode}`)}
          </Badge>
        )}
      </div>
      {health.isError && <FormError error={health.error} />}
      {health.isPending && (
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      )}
      {data && !data.enabled && <p className="text-sm text-muted-foreground">{t('off')}</p>}
      {data?.enabled && data.problems.length === 0 && <p className="text-sm">{t('healthy')}</p>}
      {data?.enabled && data.problems.length > 0 && (
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t('problems')}</p>
          <ul className="list-disc pl-5 text-destructive">
            {data.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {data?.enabled && (
        <>
          <h3 className="mt-2 text-sm font-semibold">{t('eventsTitle')}</h3>
          <p className="text-sm text-muted-foreground">{t('eventsHelp')}</p>
          {events.data && events.data.items.length === 0 && (
            <p className="text-sm">{t('eventsEmpty')}</p>
          )}
          {events.data && events.data.items.length > 0 && (
            <ul className="divide-y rounded-lg border text-sm">
              {events.data.items.map((event) => (
                <li key={event.id} className="flex flex-col gap-1 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{event.type}</span>
                    <Badge variant="warning">{t(`status.${event.status}`)}</Badge>
                  </div>
                  <span className="text-muted-foreground">{event.problem}</span>
                  <span className="text-xs text-muted-foreground">
                    {moment(event.receivedAt, { time: true })} · {event.eventId} ·{' '}
                    {t('attempts', { count: event.attempts })}
                  </span>
                  <ReviewEvent id={event.id} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** An operator has looked at an event that cannot be applied by itself and needs nothing more. */
function ReviewEvent({ id }: { id: string }) {
  const t = useTranslations('platform.billing.settings.handypay');
  const queryClient = useQueryClient();
  const review = useSubmit(async () => {
    await platformApi.reviewCollectionEvent(id);
    await queryClient.invalidateQueries({ queryKey: [...BILLING_QUERY_KEY, 'collections'] });
  });
  return (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={() => void review.submit()}
        disabled={review.pending}
      >
        {review.pending && <Loader2 className="animate-spin" aria-hidden />}
        {t('review')}
      </Button>
      <FormError error={review.error} />
    </div>
  );
}
