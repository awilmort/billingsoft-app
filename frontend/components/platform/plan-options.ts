import {
  BILLING_INTERVALS,
  PARTNER_PLAN_ID,
  PLAN_IDS,
  type BillingInterval,
  type PlanId,
} from '@billingsoft/shared';
import type { useTranslations } from 'next-intl';

/** The plans as select options, labeled in the reader's language. */
export function planOptions(t: ReturnType<typeof useTranslations<'plans.names'>>) {
  return PLAN_IDS.map((value) => ({ value, label: t(value) }));
}

/**
 * How an Organization on `plan` may pay, as select options, labeled in the reader's language: a
 * partner only monthly, as it is charged for its customers too, which are charged monthly.
 */
export function intervalOptions(
  t: ReturnType<typeof useTranslations<'plans.intervals'>>,
  plan?: PlanId,
) {
  return (plan === PARTNER_PLAN_ID ? (['monthly'] as const) : BILLING_INTERVALS).map((value) => ({
    value,
    label: t(value),
  }));
}

/** The interval an Organization on `plan` is charged by when `chosen` is what was picked. */
export const intervalFor = (plan: PlanId, chosen: BillingInterval): BillingInterval =>
  plan === PARTNER_PLAN_ID ? 'monthly' : chosen;
