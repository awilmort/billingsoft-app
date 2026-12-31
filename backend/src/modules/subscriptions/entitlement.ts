import {
  PAST_DUE_GRACE_DAYS,
  PARTNER_PLAN_ID,
  pricedPlanOf,
  type AccountLockReason,
  type LockedReason,
  type PlanId,
  type SubscriptionStatus,
} from '@billingsoft/shared';
import {
  addDays,
  addMonths,
  daysBetween,
  dominicanDate,
  dominicanMidnight,
} from '../../lib/dominicanTime';

/**
 * The pure rules of an Organization that BillingSoft charges directly, in advance, by card (shared
 * `prepaid.ts`): whether it is one, what it may do now, and what a payment does to its term (the
 * month its transactions are counted in is `billing/usageMonths.ts`). No I/O, so each is tested
 * directly.
 */

/**
 * Whether BillingSoft charges it directly, in advance. Not BillingSoft's own Organization, not a
 * partner's customer (the partner pays), not the partner, not a custom plan (negotiated): those
 * stay on their own terms, and neither is one an operator bills by hand (`billing.manual`).
 */
export function isPrepaid(
  organization: {
    _id: unknown;
    plan: PlanId;
    partnerId?: unknown;
    billing?: { manual?: boolean | null } | null;
  },
  issuerId?: string | null,
): boolean {
  if (issuerId && String(organization._id) === issuerId) return false;
  if (organization.partnerId) return false;
  if (organization.billing?.manual) return false;
  return !!pricedPlanOf(organization.plan) && organization.plan !== PARTNER_PLAN_ID;
}

/**
 * Why the Organization cannot issue by hand or by the billing job's decision (`Organization.lock`),
 * if it cannot: its own lock, or its partner's, which locks its customers with it. Whatever else
 * is true of it: paid up, or on trial.
 */
export const lockReasonOf = (
  organization: { lock?: { reason: AccountLockReason } | null },
  partner?: { lock?: { reason: AccountLockReason } | null } | null,
): AccountLockReason | undefined => organization.lock?.reason ?? partner?.lock?.reason;

export interface Term {
  anchorAt: Date;
  periodMonths: number;
  periods: number;
  paidThrough: Date;
  /** When the Organization stopped the renewal: nothing more is charged, and there is no grace. */
  canceledAt?: Date | null;
}

/** The day the last period of a term starts (`YYYY-MM-DD`). */
export const lastPeriodStart = (
  term: Pick<Term, 'anchorAt' | 'periodMonths' | 'periods'>,
): string => addMonths(dominicanDate(term.anchorAt), term.periodMonths * (term.periods - 1));

/** Two starts closer than this are one period: a month's end can move them days apart. */
const SAME_PERIOD_DAYS = 14;

/**
 * Whether a term already includes the period a card subscription began at `periodStart`. Read from
 * where its periods start and not from `paidThrough`, which a refund brings forward: a payment
 * given back is still a payment that was recorded.
 */
export const coversPeriod = (
  term: Pick<Term, 'anchorAt' | 'periodMonths' | 'periods'> | null | undefined,
  periodStart: Date,
): boolean =>
  !!term && daysBetween(lastPeriodStart(term), dominicanDate(periodStart)) < SAME_PERIOD_DAYS;

export interface Access {
  status: SubscriptionStatus;
  lockedReason?: LockedReason;
  graceEndsAt?: Date;
}

/** The instant a term's grace ends: the end of the day it falls on. */
export const graceEnd = (paidThrough: Date): Date =>
  dominicanMidnight(addDays(dominicanDate(paidThrough), PAST_DUE_GRACE_DAYS));

/**
 * What a prepaid Organization may do at `now`: work while a term it paid for runs, or its trial,
 * and for a few days after a term ends while the payment is retried (not if it cancelled);
 * otherwise it is locked (an operator's change that made a free plan cost something gives it
 * `paymentGraceUntil` first). One whose plan costs nothing (`free`: its discount covers the whole
 * price, which an operator grants deliberately and removes by hand) owes no payment, so it is
 * never locked for one and has no term to run out.
 */
export function accessOf(
  organization: {
    trialEndsAt?: Date | null;
    term?: Term | null;
    paymentGraceUntil?: Date | null;
  },
  now: Date,
  free = false,
): Access {
  if (free) return { status: 'active' };
  const { term, trialEndsAt, paymentGraceUntil } = organization;
  if (term && now < term.paidThrough) return { status: 'active' };
  // The few days of grace are for a renewal that could not be charged. An Organization that
  // cancelled has what it paid for, to the day, and then it stops.
  if (term && !term.canceledAt && now < graceEnd(term.paidThrough)) {
    return { status: 'grace', graceEndsAt: graceEnd(term.paidThrough) };
  }
  if (trialEndsAt && now < trialEndsAt) return { status: 'trial' };
  // A plan that was free and now costs something: a few days to pay before it is locked.
  if (paymentGraceUntil && now < paymentGraceUntil) {
    return { status: 'grace', graceEndsAt: paymentGraceUntil };
  }
  return {
    status: 'locked',
    lockedReason: term?.canceledAt
      ? 'canceled'
      : trialEndsAt && !term
        ? 'trial_ended'
        : 'payment_required',
  };
}

/**
 * The day an Organization's cycles start from: the day it first paid, if BillingSoft charges it by
 * card (`prepaid`), or the day its plan, or contract, started, if it pays by transfer; the day it
 * signed up when there is none yet (a trial).
 */
export const cycleAnchorOf = (
  organization: {
    createdAt: Date;
    term?: { anchorAt: Date } | null;
    contract?: { startedAt: Date } | null;
  },
  prepaid: boolean,
): Date =>
  (prepaid ? organization.term?.anchorAt : organization.contract?.startedAt) ??
  organization.createdAt;

/**
 * The term after a payment of `paidAt` for `periodMonths`. A payment that continues the term it
 * follows (a renewal, or the first payment of a price change authorized in advance) adds one more
 * period to it, keeping the anniversary; anything else (the first payment, a plan change, a
 * payment after the term lapsed) starts a new one that day, so what is paid for is never behind.
 */
export function termAfterPayment(
  previous: Term | null | undefined,
  periodMonths: number,
  paidAt: Date,
  continues: boolean,
): Term {
  if (continues && previous && previous.periodMonths === periodMonths) {
    const periods = previous.periods + 1;
    const paidThrough = dominicanMidnight(
      addMonths(dominicanDate(previous.anchorAt), periodMonths * periods),
    );
    if (paidThrough > paidAt)
      return { anchorAt: previous.anchorAt, periodMonths, periods, paidThrough };
  }
  const paidOn = dominicanDate(paidAt);
  return {
    anchorAt: dominicanMidnight(paidOn),
    periodMonths,
    periods: 1,
    paidThrough: dominicanMidnight(addMonths(paidOn, periodMonths)),
  };
}

export { usageShare, warningLevelOf } from '@billingsoft/shared';
