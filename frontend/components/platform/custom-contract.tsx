'use client';

import {
  updateOrganizationRequestSchema,
  CUSTOM_PLAN_MIN_TRANSACTIONS,
  CUSTOM_PLAN_STEP,
  customMonthlyPriceOf,
  DEFAULT_MONTHLY_PRICES,
  PARTNER_PLAN_ID,
  type PlatformOrganization,
  type UpdateOrganizationRequest,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY } from '@/components/platform/billing/billing-ui';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

/**
 * A custom plan is a contract: the monthly transactions it was agreed for and its price, charged
 * in advance by transfer. The operator assigns one (or resizes the one it has) here, answering the
 * request the Organization made if it made one, or declines the request. The price is the price
 * list's for that size unless the operator agrees another. Not for a partner, which has a plan of
 * its own.
 */
export function CustomContractSection({
  organization,
  onChange,
}: {
  organization: PlatformOrganization;
  onChange: (changes: UpdateOrganizationRequest) => Promise<void>;
}) {
  const t = useTranslations('platform.form');
  const moment = useMoment();
  const { contract, customPlanRequest } = organization;
  const [transactions, setTransactions] = useState(
    String(
      customPlanRequest?.transactions ?? contract?.transactions ?? CUSTOM_PLAN_MIN_TRANSACTIONS,
    ),
  );
  const [monthlyPrice, setMonthlyPrice] = useState('');
  const assign = useSchemaSubmit(updateOrganizationRequestSchema, onChange);
  const decline = useSubmit(onChange);

  // The price list's Scale price sets what a custom plan costs per step (the one an operator edits).
  const prices = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'plans'],
    queryFn: platformApi.billingPlans,
  });
  const scalePrice =
    prices.data?.plans.find((plan) => plan.plan === 'scale')?.monthlyPrice ??
    DEFAULT_MONTHLY_PRICES.scale;
  const size = Number(transactions);
  const listPrice = customMonthlyPriceOf(size, { ...DEFAULT_MONTHLY_PRICES, scale: scalePrice });
  const agreed = monthlyPrice.trim() === '' ? undefined : Number(monthlyPrice);

  if (organization.plan === PARTNER_PLAN_ID) return null;

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('customTitle')}</h2>
      <p className="text-sm text-muted-foreground">{t('customHint')}</p>
      {contract && (
        <p className="text-sm">
          {t('customCurrent', {
            count: contract.transactions,
            price: formatPesos(contract.monthlyPrice),
            date: moment(contract.startedAt),
          })}
        </p>
      )}
      {customPlanRequest && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
          <p>
            {t('customRequested', {
              count: customPlanRequest.transactions,
              date: moment(customPlanRequest.requestedAt),
            })}
          </p>
          <div>
            <Button
              variant="outline"
              onClick={() => void decline.submit({ customPlanRequest: null })}
              disabled={decline.pending}
            >
              {decline.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('customDecline')}
            </Button>
          </div>
          <FormError error={decline.error} />
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label={t('customTransactions')}
          hint={t('customTransactionsHint', {
            min: CUSTOM_PLAN_MIN_TRANSACTIONS,
            step: CUSTOM_PLAN_STEP,
          })}
          type="number"
          inputMode="numeric"
          step={CUSTOM_PLAN_STEP}
          value={transactions}
          onChange={(event) => setTransactions(event.target.value)}
          error={
            assign.fieldErrors['customContract.transactions'] ?? assign.fieldErrors.customContract
          }
        />
        <FormField
          label={t('customPrice')}
          hint={t('customPriceHint', {
            price: Number.isFinite(listPrice) ? formatPesos(listPrice) : '—',
          })}
          type="number"
          inputMode="decimal"
          step="0.01"
          value={monthlyPrice}
          onChange={(event) => setMonthlyPrice(event.target.value)}
          error={assign.fieldErrors['customContract.monthlyPrice']}
        />
      </div>
      <FormError error={assign.error} />
      <div>
        <Button
          className="h-11"
          onClick={() =>
            void assign.submit({
              customContract: {
                transactions: size,
                ...(agreed !== undefined && { monthlyPrice: agreed }),
              },
            })
          }
          disabled={assign.pending}
        >
          {assign.pending && <Loader2 className="animate-spin" aria-hidden />}
          {contract ? t('customResize') : t('customAssign')}
        </Button>
      </div>
    </section>
  );
}
