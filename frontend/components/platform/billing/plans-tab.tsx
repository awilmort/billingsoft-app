'use client';

import { PARTNER_CUSTOMER_DISCOUNT_PERCENT, type BillingPlan } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import {
  BILLING_QUERY_KEY,
  BillingTable,
  EmptyRow,
  Th,
  useRefreshBilling,
} from '@/components/platform/billing/billing-ui';
import { PriceChanges } from '@/components/platform/billing/price-changes';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

/**
 * The price list: what each plan costs per month before ITBIS. Editing a price reaches only the
 * Organizations that subscribe or change plan from then on, each keeping the price it contracted;
 * the history of every plan's price is kept.
 */
export function PlansTab() {
  const t = useTranslations('platform.billing.plans');
  const tPlans = useTranslations('plans.names');
  const moment = useMoment();
  const [editing, setEditing] = useState<BillingPlan | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const plans = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'plans'],
    queryFn: platformApi.billingPlans,
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-lg bg-muted p-3 text-sm">{t('help')}</p>
      {notice && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm">
          {notice}
        </p>
      )}
      {plans.isError && <FormError error={plans.error} />}

      <BillingTable caption={t('columns.plan')}>
        <thead className="border-b text-muted-foreground">
          <tr>
            <Th>{t('columns.plan')}</Th>
            <Th>{t('columns.includes')}</Th>
            <Th align="right">{t('columns.price')}</Th>
            <Th>{t('columns.lastChange')}</Th>
            <Th />
          </tr>
        </thead>
        <tbody className="divide-y">
          {plans.isPending && (
            <EmptyRow columns={5}>
              <Loader2 className="mx-auto size-5 animate-spin" aria-hidden />
            </EmptyRow>
          )}
          {plans.data?.plans.map((plan) => {
            const last = plan.history.at(-1);
            return (
              <tr key={plan.plan}>
                <th scope="row" className="px-4 py-3 text-left font-medium">
                  {tPlans(plan.plan)}
                  {plan.plan === 'partner' && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {t('partnerNote', { discount: PARTNER_CUSTOMER_DISCOUNT_PERCENT })}
                    </span>
                  )}
                </th>
                <td className="px-4 py-3 text-muted-foreground">
                  {t('includes', { users: plan.users, transactions: plan.transactions })}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  <strong>{formatPesos(plan.monthlyPrice)}</strong>
                </td>
                <td className="px-4 py-3 text-xs text-muted-foreground">
                  {last && last.changedBy !== 'system'
                    ? `${moment(last.changedAt)} · ${last.changedBy}`
                    : '—'}
                </td>
                <td className="px-4 py-3 text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(plan)}
                    aria-label={`${t('edit')}: ${tPlans(plan.plan)}`}
                  >
                    {t('edit')}
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </BillingTable>

      {plans.data && <PriceChanges plans={plans.data.plans} />}

      <EditPriceDialog
        key={editing?.plan ?? 'none'}
        plan={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          setNotice(t('saved'));
        }}
      />
    </div>
  );
}

function EditPriceDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan: BillingPlan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('platform.billing.plans');
  const tPlans = useTranslations('plans.names');
  const tCommon = useTranslations('platform.billing.common');
  const moment = useMoment();
  const refresh = useRefreshBilling();
  const [price, setPrice] = useState(plan ? String(plan.monthlyPrice) : '');
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    await platformApi.setBillingPlanPrice(plan!.plan, { monthlyPrice: Number(price) });
    await refresh();
    onSaved();
  });

  return (
    <Dialog open={!!plan} onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={t('editTitle', { plan: plan ? tPlans(plan.plan) : '' })}
        closeLabel={tCommon('close')}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void submit();
          }}
          noValidate
        >
          <FormField
            label={t('price')}
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            hint={t('beforeTax')}
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            error={fieldErrors.monthlyPrice}
            required
          />
          {plan && plan.history.length > 0 && (
            <section aria-labelledby="price-history" className="flex flex-col gap-1">
              <h3 id="price-history" className="text-sm font-medium">
                {t('history')}
              </h3>
              <ul className="text-xs text-muted-foreground">
                {[...plan.history]
                  .reverse()
                  .slice(0, 6)
                  .map((change) => (
                    <li key={change.changedAt + change.price} className="tabular-nums">
                      {moment(change.changedAt)} ·{' '}
                      {change.previous !== null && `${formatPesos(change.previous)} → `}
                      {formatPesos(change.price)} · {change.changedBy}
                    </li>
                  ))}
              </ul>
            </section>
          )}
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending || price.trim() === ''}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {tCommon('save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
