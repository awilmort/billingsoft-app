'use client';

import { PARTNER_PLAN_ID } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shell/page-header';
import { PartnerStatementSection } from '@/components/subscription/partner-statement';
import { SubscriptionSummary } from '@/components/subscription/subscription-summary';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { BuyTransactions } from '@/components/tenant/subscription/buy-transactions';
import { CardCollection } from '@/components/tenant/subscription/card-collection';
import { HowItWorks } from '@/components/tenant/subscription/how-it-works';
import { CancelSubscription } from '@/components/tenant/subscription/cancel-subscription';
import { CustomPlanRequest } from '@/components/tenant/subscription/custom-plan-request';
import { OwnCharges } from '@/components/tenant/subscription/own-charges';
import { PartnerTrialStatus } from '@/components/tenant/subscription/partner-trial-status';
import { PlanPicker } from '@/components/tenant/subscription/plan-picker';
import { ProviderLink } from '@/components/tenant/subscription/provider-link';
import { SubscriptionStatus } from '@/components/tenant/subscription/subscription-status';
import { TermsPrompt } from '@/components/tenant/subscription/terms-prompt';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { paymentIsDue, planIsFree } from '@/lib/subscription';
import { useConfirmationWindow } from '@/lib/use-confirmation-window';

const PARTNER_STATEMENT_QUERY_KEY = ['partner-statement'] as const;
const PLANS_QUERY_KEY = ['public', 'plans'] as const;

/**
 * The Organization's subscription (`/suscripcion`): its plan and usage, the plans it can change
 * to, and its payments. The plan is not the Organization's to change when its partner manages it or
 * it is custom or a partner's; payments by card go through HandyPay.
 */
export function SubscriptionView() {
  const t = useTranslations('subscription.page');
  // Back from paying, the subscription is asked for again until the processor's confirmation arrives.
  const returned = useSearchParams().get('tarjeta') === 'ok';
  const confirming = useConfirmationWindow();
  const query = useQuery({
    queryKey: SUBSCRIPTION_QUERY_KEY,
    queryFn: api.subscription,
    refetchInterval: (state) =>
      returned && confirming && state.state.data?.subscription.status !== 'active' ? 2_000 : false,
  });
  // The prices on offer now: choosing a plan contracts the one of that day.
  const plans = useQuery({ queryKey: PLANS_QUERY_KEY, queryFn: api.publicPlans });
  if (!query.data) return <QueryStatus isPending={query.isPending} error={query.error} />;
  const { subscription } = query.data;
  // Who changes the plan instead, when the Organization cannot (as the API refuses it too).
  const free = planIsFree(subscription);
  const managedBy =
    subscription.billedBy === 'partner'
      ? 'partnerManaged'
      : subscription.plan === 'custom'
        ? 'customManaged'
        : subscription.plan === PARTNER_PLAN_ID
          ? 'partnerPlanManaged'
          : free
            ? 'freeManaged'
            : null;

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />

      {(subscription.prepaid ||
        subscription.lockedReason === 'overdue' ||
        subscription.lockedReason === 'operator') && (
        <SubscriptionStatus subscription={subscription} />
      )}
      {subscription.partnerTrial && <PartnerTrialStatus subscription={subscription} />}
      {subscription.prepaid && !subscription.termsAccepted && <TermsPrompt />}
      <ProviderLink />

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

      <HowItWorks subscription={subscription} />

      {subscription.plan === PARTNER_PLAN_ID && (
        <PartnerStatementSection
          queryKey={PARTNER_STATEMENT_QUERY_KEY}
          queryFn={api.partnerStatement}
        />
      )}

      {subscription.prepaid && <BuyTransactions subscription={subscription} />}

      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">
            {paymentIsDue(subscription)
              ? t('payTitle')
              : subscription.prepaid && !subscription.term && !free
                ? t('subscribeTitle')
                : t('plansTitle')}
          </h2>
          <p className="text-muted-foreground">
            {t(managedBy ?? (subscription.prepaid ? 'plansLeadPrepaid' : 'plansLead'))}
          </p>
        </div>
        {!managedBy && plans.data && (
          <PlanPicker subscription={subscription} catalog={plans.data} />
        )}
        {!managedBy && !plans.data && (
          <QueryStatus isPending={plans.isPending} error={plans.error} />
        )}
      </section>

      {subscription.billedBy === 'billingsoft' &&
        subscription.plan !== PARTNER_PLAN_ID &&
        plans.data && <CustomPlanRequest subscription={subscription} catalog={plans.data} />}

      {!free && <CardCollection subscription={subscription} />}
      <CancelSubscription subscription={subscription} />
      <OwnCharges />
    </div>
  );
}
