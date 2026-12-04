import type { Subscription } from '@billingsoft/shared';

/**
 * Whether BillingSoft charges the Organization's plan nothing (its discount covers the whole
 * price): there is nothing to pay, so no payment is asked for and it is never locked for one.
 */
/**
 * Whether the Organization has a plan it has to pay for now: it is locked for payment, or it was
 * given a few days to pay when a discount that covered its plan stopped (a grace with no term it
 * paid for, which only that gives).
 */
export const paymentIsDue = (
  subscription: Pick<Subscription, 'status' | 'lockedReason' | 'term'>,
): boolean =>
  subscription.lockedReason === 'payment_required' ||
  (subscription.status === 'grace' && !subscription.term);

export const planIsFree = (subscription: Pick<Subscription, 'prepaid' | 'charge'>): boolean =>
  subscription.prepaid && subscription.charge?.total === 0;
