import {
  priceOf,
  type BillingInterval,
  type BillingTax,
  type MonthlyPrices,
  type OfferedPlanId,
  type Quote,
} from '@billingsoft/shared';
import { daysBetween, dominicanDate } from '../../lib/dominicanTime';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { PLAN_NAME_ES } from '../billing/chargeLines';
import { billingOf, contractFor } from '../subscriptions/billing';
import { cardQuote, type CardFee } from './cardPricing';

/**
 * What an Organization's card subscription charges, worked out when it is sent to HandyPay.
 *
 * BillingSoft charges in advance: HandyPay charges the card when it is entered, and again on the
 * same day of every month (or year) after. The amount is fixed — the plan's price after the
 * Organization's discount, ITBIS, and the card fee, which the customer pays — so nothing about a
 * month's bill varies: no proration, no extras (those are bought, in packs, and paid first).
 * A change of plan, interval, price or tax is a new subscription, confirmed again.
 */
export interface CheckoutPlan {
  plan: OfferedPlanId;
  billingInterval: BillingInterval;
  quote: Quote;
  /** HandyPay's interval. */
  interval: 'month' | 'year';
  periodMonths: 1 | 12;
  /** Days before HandyPay's first charge: 0 charges now. */
  trialDays: number;
  /** `YYYY-MM-DD`: the day it is first charged. */
  firstChargeOn: string;
  /** The day of the month it renews on. */
  renewalDay: number;
  /** Its first payment continues the term the Organization has paid for. */
  continuesTerm: boolean;
  snapshot: {
    plan: string;
    billingInterval: BillingInterval;
    monthlyPrice: number;
    tax: BillingTax;
    lines: { kind: 'plan' | 'fee'; description: string; amount: number }[];
    subtotal: number;
    itbis: number;
    total: number;
    priceChangeId?: string;
  };
}

export interface CheckoutRequest {
  plan?: OfferedPlanId;
  billingInterval?: BillingInterval;
  /** Re-authorizing at the prices a price change announced. */
  priceChange?: { id: string; prices: MonthlyPrices } | null;
}

/**
 * The subscription `organization` would pay, for the plan and interval asked for (its own by
 * default): at the price it contracted when it is the plan and interval it has, otherwise (a new
 * contract) at the price list's, or a price change's when it authorizes one. `null` when the plan
 * costs nothing (a discount covers it all): there is nothing to charge.
 */
export function planCheckout(
  organization: Pick<
    OrganizationDocument,
    'plan' | 'billingInterval' | 'discount' | 'partnerId' | 'term' | 'contract'
  >,
  request: CheckoutRequest,
  settings: { tax: BillingTax; cardFee: CardFee },
  listPrices: MonthlyPrices,
  now: Date,
): CheckoutPlan | null {
  const plan = request.plan ?? (organization.plan as OfferedPlanId);
  const billingInterval = request.billingInterval ?? organization.billingInterval;
  const sameTerm = plan === organization.plan && billingInterval === organization.billingInterval;
  const priceChange = sameTerm ? request.priceChange : null;
  const prices = priceChange?.prices ?? listPrices;

  const billing = billingOf(
    {
      plan,
      billingInterval,
      discount: organization.discount,
      partnerId: organization.partnerId,
      contract: priceChange ? undefined : contractFor(organization, plan, billingInterval),
    },
    0,
    prices,
  );
  const { charge, monthlyPrice } = billing;
  if (!charge || monthlyPrice === undefined || charge.total <= 0) return null;

  const periodMonths = billingInterval === 'annual' ? 12 : 1;
  const quote = cardQuote(
    {
      kind: 'plan',
      description: `Suscripción BillingSoft — plan ${PLAN_NAME_ES[plan]} (${billingInterval === 'annual' ? 'anual' : 'mensual'})`,
      amount: charge.total,
    },
    settings.tax,
    settings.cardFee,
  );

  const today = dominicanDate(now);
  const paidThrough = organization.term?.paidThrough;
  // Subscribing again to the plan it is paid for does not charge it twice: the card is first
  // charged on the day the term it already paid for ends. Changing plan is charged now.
  const continuesTerm = sameTerm && !!paidThrough && paidThrough > now;
  const trialDays = continuesTerm ? Math.max(1, daysBetween(today, dominicanDate(paidThrough))) : 0;
  const firstChargeOn = continuesTerm ? dominicanDate(paidThrough) : today;

  return {
    plan,
    billingInterval,
    quote,
    interval: billingInterval === 'annual' ? 'year' : 'month',
    periodMonths,
    trialDays,
    firstChargeOn,
    renewalDay: Number(firstChargeOn.slice(8)),
    continuesTerm,
    snapshot: {
      plan,
      billingInterval,
      monthlyPrice,
      tax: settings.tax,
      lines: quote.lines
        .filter((line): line is typeof line & { kind: 'plan' | 'fee' } => line.kind !== 'pack')
        .map(({ kind, description, amount }) => ({ kind, description, amount })),
      subtotal: quote.subtotal,
      itbis: quote.itbis,
      total: quote.total,
      ...(priceChange && { priceChangeId: priceChange.id }),
    },
  };
}

/** The price a plan has for one interval: used where only the number is wanted. */
export const listPriceOf = (
  plan: OfferedPlanId,
  interval: BillingInterval,
  prices: MonthlyPrices,
) => priceOf(plan, interval, prices[plan]);
