import { BILLING_INTERVALS, PLAN_IDS } from '@billingsoft/shared';
import type { useTranslations } from 'next-intl';

/** The plans as select options, labeled in the reader's language. */
export function planOptions(t: ReturnType<typeof useTranslations<'plans.names'>>) {
  return PLAN_IDS.map((value) => ({ value, label: t(value) }));
}

/** The billing intervals as select options, labeled in the reader's language. */
export function intervalOptions(t: ReturnType<typeof useTranslations<'plans.intervals'>>) {
  return BILLING_INTERVALS.map((value) => ({ value, label: t(value) }));
}
