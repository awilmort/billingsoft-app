'use client';

import {
  customPlanRequestSchema,
  type PlansResponse,
  type Subscription,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

/**
 * How an Organization whose volume the largest plan does not cover asks for a custom plan: it says
 * how many transactions a month it needs (from the catalog's minimum, in its steps, with the price
 * that comes to), and a person at BillingSoft answers with the contract. Until then it can change
 * its mind. Not for a partner's customer, who asks its partner.
 */
export function CustomPlanRequest({
  subscription,
  catalog,
}: {
  subscription: Subscription;
  catalog: PlansResponse;
}) {
  const t = useTranslations('subscription.customRequest');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const { minTransactions, stepTransactions, stepPrice } = catalog.customPlan;
  const [transactions, setTransactions] = useState(String(minTransactions));
  const refresh = () => queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY });
  const request = useSchemaSubmit(customPlanRequestSchema, async ({ transactions }) => {
    await api.requestCustomPlan(transactions);
    await refresh();
  });
  const withdraw = useSubmit(async () => {
    await api.withdrawCustomPlanRequest();
    await refresh();
  });
  const asked = subscription.customPlanRequest;
  const price = (Number(transactions) / stepTransactions) * stepPrice;

  return (
    <Card id="plan-personalizado">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {asked ? (
          <>
            <p role="status" className="text-muted-foreground">
              {t('requested', {
                count: asked.transactions,
                date: moment(asked.requestedAt),
              })}
            </p>
            <div>
              <Button
                variant="outline"
                onClick={() => void withdraw.submit()}
                disabled={withdraw.pending}
              >
                {withdraw.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('withdraw')}
              </Button>
            </div>
            <FormError error={withdraw.error} />
          </>
        ) : (
          <form
            className="flex max-w-sm flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void request.submit({ transactions: Number(transactions) });
            }}
            noValidate
          >
            <p className="text-muted-foreground">
              {t('lead', { max: catalog.plans.at(-1)!.transactions })}
            </p>
            <FormField
              label={t('label')}
              hint={t('hint', {
                min: minTransactions,
                step: stepTransactions,
                price: Number.isFinite(price) ? formatPesos(price) : '—',
              })}
              type="number"
              inputMode="numeric"
              min={minTransactions}
              step={stepTransactions}
              value={transactions}
              onChange={(event) => setTransactions(event.target.value)}
              error={request.fieldErrors.transactions}
            />
            <FormError error={request.error} />
            <div>
              <Button type="submit" disabled={request.pending || !transactions}>
                {request.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('submit')}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
