'use client';

import { usageShare, warningLevelOf, type Subscription } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { formatPesos } from '@/lib/money';
import { useCalendarDate, useMoment } from '@/lib/use-moment';

/** Past this share of the included transactions, an Organization billed in arrears is told it is close. */
const NEAR_LIMIT_PERCENT = 80;

function UsageBar({ used, limit }: { used: number; limit: number }) {
  const percent = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div
      role="presentation"
      className="h-2 overflow-hidden rounded-full bg-muted"
      aria-hidden="true"
    >
      <div
        className={percent >= 100 ? 'h-full bg-warning' : 'h-full bg-primary'}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/**
 * An Organization's plan, its trial and what it has used this month: the dashboard's home shows it
 * to the Organization, the platform console to the operator who bills it. One BillingSoft charges
 * by card in advance (`prepaid`) issues what its plan includes plus what it bought, and is warned at
 * 80, 90 and 100% of it; any other goes over the included transactions as a notice with its cost,
 * not an error. `showAmounts` is off for an Organization whose plan is charged by its partner.
 */
export function SubscriptionSummary({
  subscription,
  showAmounts,
}: {
  subscription: Subscription;
  showAmounts: boolean;
}) {
  const t = useTranslations('subscription');
  const tNames = useTranslations('plans.names');
  const tIntervals = useTranslations('plans.intervals');
  const moment = useMoment();
  const calendarDate = useCalendarDate();
  const { users, transactions, trialEndsAt, status, discount, charge } = subscription;
  const percentUsed =
    transactions.included === null
      ? null
      : Math.round((transactions.used / transactions.included) * 100);
  const warning =
    subscription.prepaid && transactions.included !== null
      ? warningLevelOf(usageShare(transactions.used, transactions.included, transactions.packs))
      : 0;

  const row = (label: string, used: number, limit: number | null) => (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="tabular-nums">
          {limit === null ? t('unlimited', { used }) : t('ofLimit', { used, limit })}
        </dd>
      </div>
      {limit !== null && <UsageBar used={used} limit={limit} />}
    </div>
  );

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          {t('planLine', {
            plan: tNames(subscription.plan),
            interval: tIntervals(subscription.billingInterval).toLowerCase(),
          })}
        </span>
        {status === 'trial' && <Badge>{t('trialActive', { date: moment(trialEndsAt!) })}</Badge>}
      </p>
      {showAmounts && discount && charge && (
        <p>
          {t('discounted', {
            discount:
              discount.kind === 'percent' ? `${discount.value} %` : formatPesos(discount.value),
            amount: formatPesos(charge.discountAmount),
            price: formatPesos(charge.price),
            total: formatPesos(charge.total),
            interval: subscription.billingInterval,
          })}
        </p>
      )}
      {status === 'grace' && !subscription.renewing && (
        <p className="rounded-lg border border-warning/40 bg-warning/5 p-3">
          {t(subscription.term ? 'graceShort' : 'discountEndedShort')}
        </p>
      )}
      {status === 'locked' && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          {t('lockedShort')}
        </p>
      )}

      <dl className="flex flex-col gap-4">
        {row(t('users'), users.used, users.limit)}
        {row(t('transactions'), transactions.used, transactions.included)}
      </dl>

      {users.limit !== null && users.used >= users.limit && (
        <p className="text-muted-foreground">{t('usersFull')}</p>
      )}
      {subscription.prepaid ? (
        <>
          {transactions.packs > 0 && (
            <p className="text-muted-foreground">{t('packsLeft', { count: transactions.packs })}</p>
          )}
          {warning >= 80 && (
            <p
              role={warning >= 100 ? 'alert' : 'status'}
              className="rounded-lg border border-warning/40 bg-warning/5 p-3"
            >
              {status === 'trial'
                ? warning >= 100
                  ? t('usageTrialExhausted', { limit: transactions.included ?? 0 })
                  : t('usageTrialWarn', {
                      used: transactions.used,
                      limit: transactions.included ?? 0,
                    })
                : t(
                    warning >= 100
                      ? 'usageExhausted'
                      : warning >= 90
                        ? 'usageWarn90'
                        : 'usageWarn80',
                  )}
            </p>
          )}
        </>
      ) : transactions.extra > 0 ? (
        <p className="rounded-lg border border-warning/40 bg-warning/5 p-3">
          {t('overLimit')}{' '}
          {showAmounts &&
          transactions.overageAmount !== null &&
          transactions.overageUnitPrice !== null
            ? t('extra', {
                count: transactions.extra,
                amount: formatPesos(transactions.overageAmount),
                unit: formatPesos(transactions.overageUnitPrice),
              })
            : t('extraNoAmount', { count: transactions.extra })}
        </p>
      ) : (
        percentUsed !== null &&
        percentUsed >= NEAR_LIMIT_PERCENT && (
          <p className="rounded-lg border border-warning/40 bg-warning/5 p-3">
            {t('nearLimit', { percent: percentUsed })}
          </p>
        )
      )}

      {showAmounts && transactions.included !== null && (
        <p className="text-muted-foreground">
          {t('remaining', { count: Math.max(0, transactions.included - transactions.used) })}
          {transactions.overageUnitPrice !== null &&
            ` ${t('addMorePrice', { unit: formatPesos(transactions.overageUnitPrice) })}`}
        </p>
      )}
      {showAmounts && subscription.recommendation && (
        <p role="status" className="rounded-lg border border-primary/40 bg-primary/5 p-3">
          {t(
            subscription.recommendation.plan === 'custom'
              ? 'recommendationCustom'
              : 'recommendation',
            {
              current: formatPesos(subscription.recommendation.currentMonthTotal),
              price: formatPesos(subscription.recommendation.monthlyPrice),
              count: subscription.recommendation.transactions,
              plan:
                subscription.recommendation.plan === 'custom'
                  ? ''
                  : tNames(subscription.recommendation.plan),
            },
          )}
        </p>
      )}

      <p className="text-muted-foreground">
        {t('resets', { date: moment(subscription.period.end) })}
        {subscription.nextChargeOn &&
          ` ${t('chargesOn', { date: calendarDate(subscription.nextChargeOn) })}`}
      </p>
      {status === 'trial' && <p className="text-muted-foreground">{t('trialNote')}</p>}
      {subscription.billedBy === 'partner' && !showAmounts && (
        <p className="text-muted-foreground">{t('billedByPartner')}</p>
      )}
    </div>
  );
}
