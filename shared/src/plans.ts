import { z } from 'zod';

/**
 * BillingSoft's plans (BILLINGSOFT_ARCHITECTURE.md §4.5): what each includes, what it costs and what
 * an extra transaction costs. Every plan issues every type of e-CF, prints the PDF with its QR,
 * receives and approves documents and keeps them; the plans differ in users and transactions only.
 *
 * Billed in Dominican pesos. The prices here are what the pricing page shows and what the API
 * tells partners; nothing else in the code writes a price down.
 */

/** Plans with published terms. A customer picks one of these. */
export const PRICED_PLAN_IDS = ['essential', 'pro', 'max'] as const;
export const pricedPlanIdSchema = z.enum(PRICED_PLAN_IDS);
export type PricedPlanId = z.infer<typeof pricedPlanIdSchema>;

/** `custom` is negotiated per customer: no published price, and no limit BillingSoft enforces. */
export const PLAN_IDS = [...PRICED_PLAN_IDS, 'custom'] as const;
export const planIdSchema = z.enum(PLAN_IDS);
export type PlanId = z.infer<typeof planIdSchema>;

export const BILLING_INTERVALS = ['monthly', 'annual'] as const;
export const billingIntervalSchema = z.enum(BILLING_INTERVALS);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

export const CURRENCY = 'DOP';

/** What paying a year up front saves against twelve months. */
export const ANNUAL_DISCOUNT_PERCENT = 10;

/** How long a self-service sign-up may try BillingSoft before subscribing; no payment method asked. */
export const TRIAL_DAYS = 15;

export interface PlanTerms {
  /** Active users (members of the Organization) the plan includes. */
  users: number;
  /** e-CF issued per calendar month the plan includes. */
  transactions: number;
  /** Per month, DOP. */
  monthlyPrice: number;
}

export const PLAN_TERMS = {
  essential: { users: 1, transactions: 300, monthlyPrice: 475 },
  pro: { users: 3, transactions: 1000, monthlyPrice: 800 },
  max: { users: 5, transactions: 3000, monthlyPrice: 1500 },
} as const satisfies Record<PricedPlanId, PlanTerms>;

/** The plan if it has published terms; `undefined` for `custom`, which is negotiated. */
export const pricedPlanOf = (plan: PlanId): PricedPlanId | undefined =>
  plan === 'custom' ? undefined : plan;

/** The plan's terms, or `undefined` for `custom`, whose limits are not BillingSoft's to enforce. */
export const termsOf = (plan: PlanId): PlanTerms | undefined => {
  const priced = pricedPlanOf(plan);
  return priced && PLAN_TERMS[priced];
};

/** Money is kept to the centavo. */
const toCentavos = (amount: number): number => Math.round(amount * 100) / 100;

/** What the plan costs for one `interval`: a month, or twelve months less the annual discount. */
export function priceOf(plan: PricedPlanId, interval: BillingInterval): number {
  const { monthlyPrice } = PLAN_TERMS[plan];
  return interval === 'monthly'
    ? monthlyPrice
    : toCentavos(monthlyPrice * 12 * (1 - ANNUAL_DISCOUNT_PERCENT / 100));
}

/** A transaction beyond the plan costs this many times what one of its own transactions does. */
export const OVERAGE_MULTIPLIER = 3;

/**
 * What one transaction beyond the plan's costs: the monthly price spread over the transactions it
 * includes, times `OVERAGE_MULTIPLIER`, to the centavo. The same whichever interval is paid.
 */
export function overageUnitPriceOf(plan: PricedPlanId): number {
  const { monthlyPrice, transactions } = PLAN_TERMS[plan];
  return toCentavos((monthlyPrice * OVERAGE_MULTIPLIER) / transactions);
}

export const overageAmountOf = (plan: PricedPlanId, extraTransactions: number): number =>
  toCentavos(extraTransactions * overageUnitPriceOf(plan));

/** `GET /v1/plans` — the plans on offer, with current prices. */
export const plansResponseSchema = z.object({
  currency: z.literal(CURRENCY),
  annualDiscountPercent: z.number(),
  plans: z.array(
    z.object({
      id: pricedPlanIdSchema,
      users: z.number(),
      /** Included per calendar month. */
      transactions: z.number(),
      /** What the plan costs per month, or for twelve months paid up front. */
      price: z.object({ monthly: z.number(), annual: z.number() }),
      /** What each transaction beyond those included costs. */
      overageUnitPrice: z.number(),
    }),
  ),
});
export type PlansResponse = z.infer<typeof plansResponseSchema>;

export function planCatalog(): PlansResponse {
  return {
    currency: CURRENCY,
    annualDiscountPercent: ANNUAL_DISCOUNT_PERCENT,
    plans: PRICED_PLAN_IDS.map((id) => ({
      id,
      users: PLAN_TERMS[id].users,
      transactions: PLAN_TERMS[id].transactions,
      price: { monthly: priceOf(id, 'monthly'), annual: priceOf(id, 'annual') },
      overageUnitPrice: overageUnitPriceOf(id),
    })),
  };
}

/**
 * Where a subscription stands: on a `trial`, past it (`trial_expired`, which warns and blocks
 * nothing until payments exist), or `active`.
 */
export const SUBSCRIPTION_STATUSES = ['trial', 'trial_expired', 'active'] as const;
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

/**
 * An Organization's subscription and what it has used of it this calendar month (Dominican time).
 * Nothing is blocked by usage but the users a plan includes: transactions beyond those included are
 * issued, and charged at `overageUnitPrice` each. `null` limits belong to `custom` plans.
 */
export const subscriptionSchema = z.object({
  plan: planIdSchema,
  billingInterval: billingIntervalSchema,
  status: subscriptionStatusSchema,
  /** When the trial ends or ended; absent once subscribed. */
  trialEndsAt: z.iso.datetime().optional(),
  /**
   * Who charges for it. A customer a partner provisioned pays the partner, never BillingSoft: its
   * plan sets its limits, and the amounts here are for the partner's accounting.
   */
  billedBy: z.enum(['billingsoft', 'partner']),
  period: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }),
  users: z.object({ used: z.number(), limit: z.number().nullable() }),
  transactions: z.object({
    used: z.number(),
    included: z.number().nullable(),
    /** Beyond those included. */
    extra: z.number(),
    overageUnitPrice: z.number().nullable(),
    /** What the extra transactions cost so far this period. */
    overageAmount: z.number().nullable(),
  }),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

/** `GET /api/subscription` and `GET /v1/subscription`. */
export const subscriptionResponseSchema = z.object({ subscription: subscriptionSchema });
export type SubscriptionResponse = z.infer<typeof subscriptionResponseSchema>;

/**
 * `PATCH /api/subscription` — an Organization changes its own plan and/or billing interval, to
 * one of the published plans, effective at once. A custom plan, and an Organization whose plan its
 * partner manages, change through BillingSoft or the partner instead.
 */
export const changeSubscriptionRequestSchema = z
  .object({ plan: pricedPlanIdSchema, billingInterval: billingIntervalSchema })
  .partial()
  .strict()
  .refine((changes) => Object.keys(changes).length > 0, 'Indique al menos un cambio.');
export type ChangeSubscriptionRequest = z.infer<typeof changeSubscriptionRequestSchema>;
