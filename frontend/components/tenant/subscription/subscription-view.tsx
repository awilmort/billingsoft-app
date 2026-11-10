'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shell/page-header';
import { SubscriptionSummary } from '@/components/subscription/subscription-summary';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { PlanPicker } from '@/components/tenant/subscription/plan-picker';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';

/**
 * The Organization's subscription (`/suscripcion`): its plan and usage, the plans it can change
 * to, and its payments. The plan is not the Organization's to change when its partner manages it or
 * it is custom; payments appear once online payment (Portaldom) is connected.
 */
export function SubscriptionView() {
  const t = useTranslations('subscription.page');
  const query = useQuery({ queryKey: SUBSCRIPTION_QUERY_KEY, queryFn: api.subscription });
  if (!query.data) return <QueryStatus isPending={query.isPending} error={query.error} />;
  const { subscription } = query.data;

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />

      <Card>
        <CardHeader>
          <CardTitle>{t('currentTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <SubscriptionSummary
            subscription={subscription}
            showAmounts={subscription.billedBy === 'billingsoft'}
          />
        </CardContent>
      </Card>

      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t('plansTitle')}</h2>
          {subscription.billedBy === 'partner' ? (
            <p className="text-muted-foreground">{t('partnerManaged')}</p>
          ) : subscription.plan === 'custom' ? (
            <p className="text-muted-foreground">{t('customManaged')}</p>
          ) : (
            <p className="text-muted-foreground">{t('plansLead')}</p>
          )}
        </div>
        {subscription.billedBy === 'billingsoft' && subscription.plan !== 'custom' && (
          <PlanPicker subscription={subscription} />
        )}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>{t('paymentsTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t('paymentsNote')}</p>
        </CardContent>
      </Card>
    </div>
  );
}
