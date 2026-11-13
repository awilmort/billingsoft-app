'use client';

import { PARTNER_PLAN_ID } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shell/page-header';
import { PartnerStatementSection } from '@/components/subscription/partner-statement';
import { SubscriptionSummary } from '@/components/subscription/subscription-summary';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { PlanPicker } from '@/components/tenant/subscription/plan-picker';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';

const PARTNER_STATEMENT_QUERY_KEY = ['partner-statement'] as const;
const PLANS_QUERY_KEY = ['public', 'plans'] as const;

/**
 * The Organization's subscription (`/suscripcion`): its plan and usage, the plans it can change
 * to, and its payments. The plan is not the Organization's to change when its partner manages it or
 * it is custom or a partner's; payments appear once online payment (Portaldom) is connected.
 */
export function SubscriptionView() {
  const t = useTranslations('subscription.page');
  const query = useQuery({ queryKey: SUBSCRIPTION_QUERY_KEY, queryFn: api.subscription });
  // The prices on offer now: choosing a plan contracts the one of that day.
  const plans = useQuery({ queryKey: PLANS_QUERY_KEY, queryFn: api.publicPlans });
  if (!query.data) return <QueryStatus isPending={query.isPending} error={query.error} />;
  const { subscription } = query.data;
  // Who changes the plan instead, when the Organization cannot (as the API refuses it too).
  const managedBy =
    subscription.billedBy === 'partner'
      ? 'partnerManaged'
      : subscription.plan === 'custom'
        ? 'customManaged'
        : subscription.plan === PARTNER_PLAN_ID
          ? 'partnerPlanManaged'
          : null;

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

      {subscription.plan === PARTNER_PLAN_ID && (
        <PartnerStatementSection
          queryKey={PARTNER_STATEMENT_QUERY_KEY}
          queryFn={api.partnerStatement}
        />
      )}

      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t('plansTitle')}</h2>
          <p className="text-muted-foreground">{t(managedBy ?? 'plansLead')}</p>
        </div>
        {!managedBy && plans.data && (
          <PlanPicker subscription={subscription} catalog={plans.data} />
        )}
        {!managedBy && !plans.data && (
          <QueryStatus isPending={plans.isPending} error={plans.error} />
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
