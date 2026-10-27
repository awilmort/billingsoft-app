'use client';

import {
  createApiKeyRequestSchema,
  setWebhookRequestSchema,
  type ApiKey,
  type WebhookDelivery,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { z } from 'zod';
import { FormError, FormField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useApiForm } from '@/lib/use-api-form';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

const KEYS_QUERY_KEY = ['api-keys'] as const;
const WEBHOOK_QUERY_KEY = ['webhook'] as const;
export const DOCS_URL = 'https://api.billingsoft.net/v1/docs';

/** A secret shown once, with the reminder that it cannot be shown again. */
function ShownOnce({ label, secret }: { label: string; secret: string }) {
  const t = useTranslations('integrations');
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <p className="font-medium">{label}</p>
      <code className="break-all">{secret}</code>
      <p className="text-muted-foreground">{t('shownOnce')}</p>
    </div>
  );
}

/** API keys and the webhook of the Organization: what an integration needs (implementation plan 11). */
export function IntegrationsView() {
  const t = useTranslations('integrations');
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <PageHeader
        title={t('title')}
        description={t('description')}
        action={
          <Button asChild variant="outline" className="h-11">
            <a href={DOCS_URL} target="_blank" rel="noopener">
              {t('docs')}
            </a>
          </Button>
        }
      />
      <ApiKeys />
      <WebhookSection />
    </div>
  );
}

function ApiKeys() {
  const t = useTranslations('integrations.keys');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const [created, setCreated] = useState<string>();
  const keys = useQuery({ queryKey: KEYS_QUERY_KEY, queryFn: api.apiKeys });
  const { form, error, submitWith, pending } = useApiForm<
    { name: string },
    z.output<typeof createApiKeyRequestSchema>
  >(createApiKeyRequestSchema, { defaultValues: { name: '' } });
  const revoke = useSubmit(async (key: ApiKey) => {
    await api.revokeApiKey(key.id);
    await queryClient.invalidateQueries({ queryKey: KEYS_QUERY_KEY });
  });

  const onCreate = submitWith(async (request) => {
    setCreated(undefined);
    setCreated((await api.createApiKey(request)).key);
    form.reset();
    await queryClient.invalidateQueries({ queryKey: KEYS_QUERY_KEY });
  });

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <p className="text-sm text-muted-foreground">{t('help')}</p>
      <form onSubmit={onCreate} className="flex flex-wrap items-end gap-3" noValidate>
        <div className="min-w-0 flex-1">
          <FormField
            label={t('name')}
            hint={t('nameHint')}
            {...form.register('name')}
            error={form.formState.errors.name?.message}
          />
        </div>
        <Button type="submit" className="h-11" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('create')}
        </Button>
      </form>
      <FormError error={error} />
      {created && <ShownOnce label={t('created')} secret={created} />}
      {!keys.data && <QueryStatus isPending={keys.isPending} error={keys.error} />}
      {keys.data?.keys.length === 0 && (
        <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{t('empty')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {keys.data?.keys.map((key) => (
          <li
            key={key.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card p-3 text-sm"
          >
            <span className="font-medium">{key.name}</span>
            <code>{key.prefix}…</code>
            <span className="text-muted-foreground">
              {key.lastUsedAt
                ? t('lastUsed', { date: moment(key.lastUsedAt, { time: true }) })
                : t('neverUsed')}
            </span>
            {key.revokedAt ? (
              <Badge variant="destructive">{t('revoked')}</Badge>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={revoke.pending}
                onClick={() => void revoke.submit(key)}
              >
                {t('revoke')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <FormError error={revoke.error} />
    </section>
  );
}

const DELIVERY_BADGES = {
  pending: 'warning',
  delivered: 'success',
  failed: 'destructive',
} as const;

function DeliveryRow({ delivery }: { delivery: WebhookDelivery }) {
  const t = useTranslations('integrations.webhook');
  const moment = useMoment();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
      <code>{delivery.type}</code>
      <Badge variant={DELIVERY_BADGES[delivery.status]}>{t(`statuses.${delivery.status}`)}</Badge>
      <span className="text-muted-foreground">{t('attempts', { count: delivery.attempts })}</span>
      <span className="text-muted-foreground">{moment(delivery.createdAt, { time: true })}</span>
      {delivery.lastError && <span className="text-destructive">{delivery.lastError}</span>}
    </li>
  );
}

function WebhookSection() {
  const t = useTranslations('integrations.webhook');
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState<string>();
  const webhook = useQuery({ queryKey: WEBHOOK_QUERY_KEY, queryFn: api.webhook });
  const { form, error, submitWith, pending } = useApiForm<
    { url: string },
    z.output<typeof setWebhookRequestSchema>
  >(setWebhookRequestSchema, { defaultValues: { url: '' } });
  const rotate = useSubmit(async () => {
    setSecret((await api.rotateWebhookSecret()).secret);
  });

  const onSave = submitWith(async (request) => {
    setSecret(undefined);
    setSecret((await api.setWebhook(request)).secret);
    await queryClient.invalidateQueries({ queryKey: WEBHOOK_QUERY_KEY });
  });

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <p className="text-sm text-muted-foreground">{t('help')}</p>
      {webhook.data?.webhook && (
        <p className="text-sm">
          {t('current')} <code className="break-all">{webhook.data.webhook.url}</code>
        </p>
      )}
      <form onSubmit={onSave} className="flex flex-wrap items-end gap-3" noValidate>
        <div className="min-w-0 flex-1">
          <FormField
            label={t('url')}
            type="url"
            hint={t('urlHint')}
            {...form.register('url')}
            error={form.formState.errors.url?.message}
          />
        </div>
        <Button type="submit" className="h-11" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('save')}
        </Button>
      </form>
      <FormError error={error} />
      {webhook.data?.webhook && (
        <Button
          variant="outline"
          className="h-11 self-start"
          disabled={rotate.pending}
          onClick={() => void rotate.submit()}
        >
          {t('rotate')}
        </Button>
      )}
      <FormError error={rotate.error} />
      {secret && <ShownOnce label={t('secret')} secret={secret} />}
      {!webhook.data && <QueryStatus isPending={webhook.isPending} error={webhook.error} />}
      {!!webhook.data?.deliveries.length && (
        <>
          <h3 className="font-medium">{t('deliveries')}</h3>
          <ul className="divide-y rounded-xl border bg-card">
            {webhook.data.deliveries.map((delivery) => (
              <DeliveryRow key={delivery.id} delivery={delivery} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
