import { z } from 'zod';

/**
 * BillingSoft's plans (BILLINGSOFT_ARCHITECTURE.md §4.5): what each includes, what it costs and what
 * an extra transaction costs. Every plan issues every type of e-CF, prints the PDF with its QR,
 * receives and approves documents and keeps them; the plans differ in users and transactions, and Esencial has no API.
 *
 * Billed in Dominican pesos. The prices here are what the pricing page shows and what the API
 * tells partners; nothing else in the code writes a price down. A price covers what collecting it by
 * card costs (HandyPay: 4.9% and US$0.40), and is the same however it is paid.
 */

/** The plans a customer picks, and a partner sends for its own customers. */
export const OFFERED_PLAN_IDS = ['essential', 'pro', 'max', 'business', 'scale'] as const;
export const offeredPlanIdSchema = z.enum(OFFERED_PLAN_IDS);
export type OfferedPlanId = z.infer<typeof offeredPlanIdSchema>;

/**
 * The plan of a partner (§6.4): software that provisions Organizations for its own customers and
 * acts for them. Nobody picks it: an operator assigns it, and it is what makes an Organization a
 * partner. It costs a monthly platform fee; its customers' plans cost less than retail
 * (`PARTNER_CUSTOMER_DISCOUNT`).
 */
export const PARTNER_PLAN_ID = 'partner';

/**
 * The plans that include the public API (keys, `/v1`, webhooks): everything but Esencial, which is
 * for a single person issuing from the app. Stated as what includes it, so a plan added later does
 * not until it is chosen. Whether an Organization may use it also depends on who provisioned it
 * (a partner's customers never hold keys: the partner acts for them).
 */
export const PLANS_WITH_API = [
  'pro',
  'max',
  'business',
  'scale',
  PARTNER_PLAN_ID,
  'custom',
] as const;
export const planIncludesApi = (plan: string): boolean =>
  (PLANS_WITH_API as readonly string[]).includes(plan);

/** Plans with published terms: what each includes and what it costs. */
export const PRICED_PLAN_IDS = [...OFFERED_PLAN_IDS, PARTNER_PLAN_ID] as const;
export type PricedPlanId = (typeof PRICED_PLAN_IDS)[number];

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

/**
 * A transaction beyond a plan costs this many times one of the plan's own: for the plans up to Max
 * it is a lever to move the customer to the plan that fits.
 */
const STANDARD_OVERAGE_MULTIPLIER = 3;

/**
 * The same for the plans of 10,000 transactions or more and for custom contracts: a customer that
 * large chose a size that covers its needs, so going over is the exception and is charged close to
 * what its own transactions cost.
 */
export const VOLUME_OVERAGE_MULTIPLIER = 1.25;

export interface PlanTerms {
  /** Active users (members of the Organization) the plan includes. */
  users: number;
  /** e-CF issued per calendar month the plan includes. */
  transactions: number;
  /** Per month, DOP. */
  monthlyPrice: number;
  /** What an extra transaction costs, in times what one of the plan's own does. */
  overageMultiplier: number;
}

export const PLAN_TERMS = {
  essential: {
    users: 1,
    transactions: 300,
    monthlyPrice: 530,
    overageMultiplier: STANDARD_OVERAGE_MULTIPLIER,
  },
  pro: {
    users: 3,
    transactions: 1000,
    monthlyPrice: 870,
    overageMultiplier: STANDARD_OVERAGE_MULTIPLIER,
  },
  max: {
    users: 5,
    transactions: 3000,
    monthlyPrice: 1610,
    overageMultiplier: STANDARD_OVERAGE_MULTIPLIER,
  },
  business: {
    users: 10,
    transactions: 10_000,
    monthlyPrice: 4760,
    overageMultiplier: VOLUME_OVERAGE_MULTIPLIER,
  },
  scale: {
    users: 20,
    transactions: 25_000,
    monthlyPrice: 10_550,
    overageMultiplier: VOLUME_OVERAGE_MULTIPLIER,
  },
  /**
   * The partner's platform fee, and what its own Organization (its team, and the documents it
   * issues itself) gets with it: the size of Max. Its customers are charged separately.
   */
  partner: {
    users: 5,
    transactions: 3000,
    monthlyPrice: 1610,
    overageMultiplier: STANDARD_OVERAGE_MULTIPLIER,
  },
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

/**
 * Monthly prices by plan, in pesos before ITBIS: the price list an operator edits, or the prices an
 * Organization contracted. `PLAN_TERMS` holds the prices the list starts from.
 */
export type MonthlyPrices = Readonly<Record<PricedPlanId, number>>;
export const DEFAULT_MONTHLY_PRICES: MonthlyPrices = Object.fromEntries(
  PRICED_PLAN_IDS.map((id) => [id, PLAN_TERMS[id].monthlyPrice]),
) as Record<PricedPlanId, number>;

/**
 * What a monthly price comes to for one `interval`: a month, or twelve months less the annual
 * discount.
 */
export function priceForInterval(monthlyPrice: number, interval: BillingInterval): number {
  return interval === 'monthly'
    ? monthlyPrice
    : toCentavos(monthlyPrice * 12 * (1 - ANNUAL_DISCOUNT_PERCENT / 100));
}

/**
 * What the plan costs for one `interval`: a month, or twelve months less the annual discount.
 * `monthlyPrice` is the price it is charged at: the list's, or what an Organization contracted.
 */
export function priceOf(
  plan: PricedPlanId,
  interval: BillingInterval,
  monthlyPrice: number = PLAN_TERMS[plan].monthlyPrice,
): number {
  return priceForInterval(monthlyPrice, interval);
}

/**
 * What a plan, or a custom contract, gives for its monthly price: the transactions it includes and
 * how dear the ones beyond them are. Everything an extra transaction costs follows from it.
 */
export type Allowance = Pick<PlanTerms, 'transactions' | 'monthlyPrice' | 'overageMultiplier'>;

/**
 * What one transaction beyond the allowance costs: the monthly price spread over the transactions
 * it includes, times its multiplier, to the centavo. The same whichever interval is paid.
 */
export const overageUnitPriceFor = ({
  monthlyPrice,
  transactions,
  overageMultiplier,
}: Allowance): number => toCentavos((monthlyPrice * overageMultiplier) / transactions);

export const overageAmountFor = (allowance: Allowance, extraTransactions: number): number =>
  toCentavos(extraTransactions * overageUnitPriceFor(allowance));

/**
 * What a plan gives for its price. `monthlyPrice` is the price it is charged at: the list's, or
 * what an Organization contracted.
 */
export const planAllowanceOf = (plan: PricedPlanId, monthlyPrice?: number): Allowance => ({
  ...PLAN_TERMS[plan],
  ...(monthlyPrice !== undefined && { monthlyPrice }),
});

/** What one transaction beyond the plan's costs; see `overageUnitPriceFor`. */
export const overageUnitPriceOf = (plan: PricedPlanId, monthlyPrice?: number): number =>
  overageUnitPriceFor(planAllowanceOf(plan, monthlyPrice));

export const overageAmountOf = (
  plan: PricedPlanId,
  extraTransactions: number,
  monthlyPrice?: number,
): number => overageAmountFor(planAllowanceOf(plan, monthlyPrice), extraTransactions);

/**
 * Custom plans: for a business whose volume is more than the largest plan includes. What it is
 * sized to, and what it costs, is agreed in a contract (`Organization.contract`): the monthly
 * transactions, in steps of `CUSTOM_PLAN_STEP` from the largest plan on, at the price of one step
 * the price list sets by that plan (so the price per transaction is the same at any size). Its
 * extra transactions cost what `VOLUME_OVERAGE_MULTIPLIER` says. Customers ask for one, a partner
 * offers it to its customers, and an operator assigns it; BillingSoft charges it in advance, and
 * the extras of a month on the next charge, and never blocks issuing.
 */
export const CUSTOM_PLAN_STEP = 5000;
export const CUSTOM_PLAN_MIN_TRANSACTIONS = PLAN_TERMS.scale.transactions + CUSTOM_PLAN_STEP;
export const CUSTOM_PLAN_MAX_TRANSACTIONS = 1_000_000;

/** The monthly transactions of a custom contract: a whole number of steps, within the limits. */
export const customTransactionsSchema = z
  .number('Indique las transacciones mensuales del plan personalizado.')
  .int('Use un número entero.')
  .min(
    CUSTOM_PLAN_MIN_TRANSACTIONS,
    `El plan personalizado empieza en ${CUSTOM_PLAN_MIN_TRANSACTIONS} transacciones al mes: por debajo hay un plan que cubre lo que necesita.`,
  )
  .max(
    CUSTOM_PLAN_MAX_TRANSACTIONS,
    `Para más de ${CUSTOM_PLAN_MAX_TRANSACTIONS} transacciones al mes escríbanos.`,
  )
  .refine(
    (transactions) => transactions % CUSTOM_PLAN_STEP === 0,
    `Use múltiplos de ${CUSTOM_PLAN_STEP} transacciones.`,
  );

/**
 * `POST /api/subscription/custom-plan-request` — an Organization asks for a custom plan of
 * `transactions` a month. An operator reviews it and answers by assigning the plan or declining.
 */
export const customPlanRequestSchema = z
  .object({ transactions: customTransactionsSchema })
  .strict();
export type CustomPlanRequest = z.infer<typeof customPlanRequestSchema>;

/**
 * What a plan chosen for a customer must say about a custom plan: its monthly transactions, and
 * only then. Used by the requests that choose a plan for a customer (a partner's, an operator's).
 */
export function checkCustomPlanChoice(
  choice: { plan?: string; customTransactions?: number },
  ctx: z.RefinementCtx,
): void {
  if (choice.plan === 'custom' && choice.customTransactions === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['customTransactions'],
      message: 'Indique las transacciones mensuales del plan personalizado.',
    });
  }
  if (choice.plan !== 'custom' && choice.customTransactions !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['customTransactions'],
      message: 'Solo el plan personalizado lleva transacciones: elija `plan: custom`.',
    });
  }
}

/** What each step of a custom contract adds to its monthly price, by the price list's largest plan. */
export const customStepPriceOf = (prices: MonthlyPrices = DEFAULT_MONTHLY_PRICES): number =>
  toCentavos((prices.scale * CUSTOM_PLAN_STEP) / PLAN_TERMS.scale.transactions);

/** The monthly price of a custom contract of `transactions` (valid: see `customTransactionsSchema`). */
export const customMonthlyPriceOf = (
  transactions: number,
  prices: MonthlyPrices = DEFAULT_MONTHLY_PRICES,
): number => toCentavos((transactions / CUSTOM_PLAN_STEP) * customStepPriceOf(prices));

/** What a custom contract gives: its transactions for its price, extras at the volume multiplier. */
export const customAllowanceOf = (contract: {
  transactions: number;
  monthlyPrice: number;
}): Allowance => ({ ...contract, overageMultiplier: VOLUME_OVERAGE_MULTIPLIER });

/** The sum of amounts in pesos, to the centavo: floating-point sums of centavos drift. */
export const sumPesos = (amounts: readonly number[]): number =>
  toCentavos(amounts.reduce((total, amount) => total + amount, 0));

const hasAtMostCentavos = (value: number): boolean => toCentavos(value) === value;

/**
 * A discount an operator grants an Organization on what its plan costs, until the operator removes
 * it. `percent` is a share of the plan's price, `amount` is pesos off each charge (a month's on a
 * monthly plan, a year's on an annual one). It never touches what extra transactions cost, and a
 * custom plan, which has no published price, takes none.
 */
export const DISCOUNT_KINDS = ['percent', 'amount'] as const;

export const planDiscountSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('percent'),
    value: z
      .number()
      .gt(0, 'Ingrese un porcentaje mayor que 0.')
      .max(100, 'El porcentaje no puede pasar de 100.')
      .refine(hasAtMostCentavos, 'Use a lo sumo dos decimales.'),
  }),
  z.object({
    kind: z.literal('amount'),
    value: z
      .number()
      .gt(0, 'Ingrese un monto mayor que 0.')
      .refine(hasAtMostCentavos, 'Use a lo sumo dos decimales.'),
  }),
]);
export type PlanDiscount = z.infer<typeof planDiscountSchema>;

/**
 * What a partner's customers cost the partner below retail: the plan a partner sends for a
 * customer is charged to the partner at its price less this share. It comes off the plan's price
 * only, never off extra transactions, like any discount.
 */
export const PARTNER_CUSTOMER_DISCOUNT_PERCENT = 30;
export const PARTNER_CUSTOMER_DISCOUNT: PlanDiscount = {
  kind: 'percent',
  value: PARTNER_CUSTOMER_DISCOUNT_PERCENT,
};

/** What one charge for a plan comes to: its price, the discount taken off it, and what is owed. */
export const planChargeSchema = z.object({
  price: z.number(),
  discountAmount: z.number(),
  total: z.number(),
});
export type PlanCharge = z.infer<typeof planChargeSchema>;

/**
 * What a monthly price charges for one `interval` once `discount` is taken off (the annual saving
 * already included). `share` is the part of the period charged, in the first month of a plan: the
 * price and a discount in pesos both take that share of themselves. A discount in pesos never
 * takes more than the price: the charge is then nothing, not negative.
 */
export function planChargeFor(
  monthlyPrice: number,
  interval: BillingInterval,
  discount?: PlanDiscount,
  share = 1,
): PlanCharge {
  const price = toCentavos(priceForInterval(monthlyPrice, interval) * share);
  const wanted = !discount
    ? 0
    : discount.kind === 'percent'
      ? toCentavos((price * discount.value) / 100)
      : toCentavos(discount.value * share);
  const discountAmount = Math.min(price, wanted);
  return { price, discountAmount, total: toCentavos(price - discountAmount) };
}

/** What the plan charges for one `interval` once `discount` is taken off its price; see `planChargeFor`. */
export const planChargeOf = (
  plan: PricedPlanId,
  interval: BillingInterval,
  discount?: PlanDiscount,
  monthlyPrice: number = PLAN_TERMS[plan].monthlyPrice,
  share = 1,
): PlanCharge => planChargeFor(monthlyPrice, interval, discount, share);

/**
 * A plan that would have cost the Organization less this month than the one it is on, the extra
 * transactions included: what the app suggests when it has gone over what it contracted.
 */
export const upgradeRecommendationSchema = z.object({
  plan: z.union([offeredPlanIdSchema, z.literal('custom')]),
  /** What the plan includes per month; for `custom`, what to ask for. */
  transactions: z.number().int(),
  /** What it costs per month, with the Organization's discount. */
  monthlyPrice: z.number(),
  /** What the current plan has cost this month: its price and the extra transactions. */
  currentMonthTotal: z.number(),
});
export type UpgradeRecommendation = z.infer<typeof upgradeRecommendationSchema>;

/**
 * The smallest plan that covers what `used` this month and costs less than staying on `allowance`
 * with its extras, or a custom contract when `used` is beyond the largest plan; none when staying
 * is the cheapest, or `used` is within the allowance. Compared at what the Organization pays: its
 * `discount` is taken off every plan's price, never off the extras.
 */
export function upgradeRecommendationOf(input: {
  allowance: Allowance;
  used: number;
  prices: MonthlyPrices;
  discount?: PlanDiscount;
}): UpgradeRecommendation | null {
  const { allowance, used, prices, discount } = input;
  if (used <= allowance.transactions) return null;
  const monthly = (monthlyPrice: number) => planChargeFor(monthlyPrice, 'monthly', discount).total;
  const currentMonthTotal = toCentavos(
    monthly(allowance.monthlyPrice) + overageAmountFor(allowance, used - allowance.transactions),
  );

  const plan = OFFERED_PLAN_IDS.find(
    (id) =>
      PLAN_TERMS[id].transactions >= used && PLAN_TERMS[id].transactions > allowance.transactions,
  );
  if (plan) {
    const monthlyPrice = monthly(prices[plan]);
    return monthlyPrice < currentMonthTotal
      ? { plan, transactions: PLAN_TERMS[plan].transactions, monthlyPrice, currentMonthTotal }
      : null;
  }
  const transactions = Math.max(
    CUSTOM_PLAN_MIN_TRANSACTIONS,
    Math.ceil(used / CUSTOM_PLAN_STEP) * CUSTOM_PLAN_STEP,
  );
  const monthlyPrice = monthly(customMonthlyPriceOf(transactions, prices));
  return transactions > allowance.transactions && monthlyPrice < currentMonthTotal
    ? { plan: 'custom', transactions, monthlyPrice, currentMonthTotal }
    : null;
}

/**
 * `GET /v1/plans` — the plans on offer, with current prices: what a customer pays at retail, and
 * what a partner pays BillingSoft for a customer on the plan (`partnerPrice`).
 */
export const plansResponseSchema = z.object({
  currency: z.literal(CURRENCY),
  annualDiscountPercent: z.number(),
  /** The share a partner's customers cost the partner below retail. */
  partnerDiscountPercent: z.number(),
  /** The Partner plan itself: its platform fee, and what it includes for the partner's own use. */
  partnerPlan: z.object({
    users: z.number(),
    transactions: z.number(),
    price: z.object({ monthly: z.number(), annual: z.number() }),
  }),
  /**
   * The custom plan, for a volume the largest plan does not cover: its size is `transactions` per
   * month, a whole number of `stepTransactions` from `minTransactions` to `maxTransactions`, and
   * it costs `stepPrice` per month for each step (a partner pays that less `partnerDiscountPercent`).
   */
  customPlan: z.object({
    minTransactions: z.number().int(),
    maxTransactions: z.number().int(),
    stepTransactions: z.number().int(),
    stepPrice: z.number(),
    /** What each transaction beyond those the contract includes costs. */
    overageUnitPrice: z.number(),
  }),
  plans: z.array(
    z.object({
      id: offeredPlanIdSchema,
      users: z.number(),
      /** Included per calendar month. */
      transactions: z.number(),
      /** What the plan costs per month, or for twelve months paid up front. */
      price: z.object({ monthly: z.number(), annual: z.number() }),
      /** What the partner pays for a customer on the plan, per month or for twelve months. */
      partnerPrice: z.object({ monthly: z.number(), annual: z.number() }),
      /** What each transaction beyond those included costs. */
      overageUnitPrice: z.number(),
    }),
  ),
});
export type PlansResponse = z.infer<typeof plansResponseSchema>;

export function planCatalog(prices: MonthlyPrices = DEFAULT_MONTHLY_PRICES): PlansResponse {
  const partnerPrice = (id: OfferedPlanId, interval: BillingInterval) =>
    planChargeOf(id, interval, PARTNER_CUSTOMER_DISCOUNT, prices[id]).total;
  return {
    currency: CURRENCY,
    annualDiscountPercent: ANNUAL_DISCOUNT_PERCENT,
    partnerDiscountPercent: PARTNER_CUSTOMER_DISCOUNT_PERCENT,
    partnerPlan: {
      users: PLAN_TERMS.partner.users,
      transactions: PLAN_TERMS.partner.transactions,
      price: {
        monthly: priceOf('partner', 'monthly', prices.partner),
        annual: priceOf('partner', 'annual', prices.partner),
      },
    },
    customPlan: {
      minTransactions: CUSTOM_PLAN_MIN_TRANSACTIONS,
      maxTransactions: CUSTOM_PLAN_MAX_TRANSACTIONS,
      stepTransactions: CUSTOM_PLAN_STEP,
      stepPrice: customStepPriceOf(prices),
      overageUnitPrice: overageUnitPriceFor(
        customAllowanceOf({
          transactions: CUSTOM_PLAN_MIN_TRANSACTIONS,
          monthlyPrice: customMonthlyPriceOf(CUSTOM_PLAN_MIN_TRANSACTIONS, prices),
        }),
      ),
    },
    plans: OFFERED_PLAN_IDS.map((id) => ({
      id,
      users: PLAN_TERMS[id].users,
      transactions: PLAN_TERMS[id].transactions,
      price: {
        monthly: priceOf(id, 'monthly', prices[id]),
        annual: priceOf(id, 'annual', prices[id]),
      },
      partnerPrice: {
        monthly: partnerPrice(id, 'monthly'),
        annual: partnerPrice(id, 'annual'),
      },
      overageUnitPrice: overageUnitPriceOf(id, prices[id]),
    })),
  };
}

/**
 * Where a subscription stands:
 * - `trial`: the free trial has not ended;
 * - `active`: a term it paid for is running;
 * - `grace`: the term ended without a payment; it still works while the payment is retried;
 * - `locked`: nothing is paid for, or an operator or the billing job locked it for a transfer that
 *   was not confirmed: BillingSoft does not issue for it until that is settled.
 * Only an Organization BillingSoft charges directly (`prepaid`) is ever `grace`.
 */
export const SUBSCRIPTION_STATUSES = ['trial', 'active', 'grace', 'locked'] as const;
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

/**
 * Why an Organization is locked by hand or by the billing job (`Organization.lock`): a charge to pay
 * by transfer went unpaid past its due date and the grace days (`overdue`), or an operator locked
 * it (`operator`).
 */
export const ACCOUNT_LOCK_REASONS = ['overdue', 'operator'] as const;
export const accountLockReasonSchema = z.enum(ACCOUNT_LOCK_REASONS);
export type AccountLockReason = z.infer<typeof accountLockReasonSchema>;

export const LOCKED_REASONS = [
  'trial_ended',
  'payment_required',
  'canceled',
  ...ACCOUNT_LOCK_REASONS,
] as const;
export const lockedReasonSchema = z.enum(LOCKED_REASONS);
export type LockedReason = z.infer<typeof lockedReasonSchema>;

/** The price change an Organization has been told of, and what it comes to for it. */
export const priceChangeNoticeSchema = z.object({
  id: z.string(),
  /** `YYYY-MM-DD`. */
  effectiveOn: z.string(),
  /** What each charge costs it now, and what each will cost, ITBIS included. */
  currentTotal: z.number(),
  newTotal: z.number(),
  /** It already authorized the new price: nothing is left for it to do. */
  authorized: z.boolean(),
});
export type PriceChangeNotice = z.infer<typeof priceChangeNoticeSchema>;

/**
 * An Organization's subscription and what it has used of it this calendar month (Dominican time).
 * What it pays follows the day it subscribed, and what it may issue follows the calendar. One
 * BillingSoft charges directly (`prepaid`) pays in advance, by card, from the day it subscribed and
 * the same day every month after, and the transactions it issues beyond those its plan includes
 * come out of the packs it bought. One that pays by bank transfer (a custom contract, a partner,
 * one that chose it) is charged in advance on the same day of each month, and the transactions
 * beyond those it includes, which are never blocked, in the first charge after the month is over,
 * at `overageUnitPrice` each; it is locked when a charge goes unpaid. Either way, the plan's
 * transactions start again on the 1st of every month, and in the month it starts it has them all.
 * `null` limits belong to `custom` plans with no contract (quoted, nothing enforced).
 */
export const subscriptionSchema = z.object({
  plan: planIdSchema,
  billingInterval: billingIntervalSchema,
  status: subscriptionStatusSchema,
  /** BillingSoft charges it directly, in advance, by card; see above. */
  prepaid: z.boolean(),
  /** Why it is locked, when it is. */
  lockedReason: lockedReasonSchema.optional(),
  /** When the grace after an unpaid term ends, if it is in it. */
  graceEndsAt: z.iso.datetime().optional(),
  /** In that grace, its card is being charged for the next term and has not been refused. */
  renewing: z.literal(true).optional(),
  /** The term it has paid for (a month or a year), if any. */
  term: z
    .object({
      start: z.iso.datetime(),
      end: z.iso.datetime(),
      periodMonths: z.number().int(),
      /** When it cancelled: it keeps working until `end`, and is not charged again. */
      canceledAt: z.iso.datetime().optional(),
    })
    .nullable(),
  /** When it asked to cancel, if BillingSoft bills it by hand and an operator is to end its plan. */
  cancellationRequestedAt: z.iso.datetime().optional(),
  /** The custom plan it asked for, until an operator answers: what it asked for and when. */
  customPlanRequest: z
    .object({ transactions: z.number().int(), requestedAt: z.iso.datetime() })
    .optional(),
  /** When the trial ends or ended; absent once subscribed. */
  trialEndsAt: z.iso.datetime().optional(),
  /**
   * Set while a partner's trial applies to the Organization: its own, if it is the partner, or its
   * partner's, if it is a customer (which is on trial as long as the partner is). The partner also
   * sees how much of its limits it has used.
   */
  partnerTrial: z
    .object({
      role: z.enum(['partner', 'tenant']),
      tenants: z.number().int().optional(),
      documents: z.number().int().optional(),
    })
    .optional(),
  /** It accepted the version of the terms and conditions in force. */
  termsAccepted: z.boolean(),
  /** A price change it was told of that it has yet to deal with, if any. */
  priceChange: priceChangeNoticeSchema.nullable(),
  /**
   * Who charges the Organization. A customer a partner provisioned pays the partner, never
   * BillingSoft: its plan sets its limits, and the amounts here are what BillingSoft charges the
   * partner for it (the partner's own price to the customer is its own).
   */
  billedBy: z.enum(['billingsoft', 'partner']),
  /**
   * The discount on the plan's price: the one its operator granted, or, for a partner's customer,
   * `PARTNER_CUSTOMER_DISCOUNT`.
   */
  discount: planDiscountSchema.optional(),
  /**
   * What one billing period of the plan costs once the discount is taken off, `null` on a custom
   * plan (negotiated, so no price to work out).
   */
  charge: planChargeSchema.nullable(),
  /**
   * A plan that would have cost it less this month than its own, extra transactions included:
   * what to suggest it when it has gone over. `null` when it has not, or its own is the cheapest.
   */
  recommendation: upgradeRecommendationSchema.nullable(),
  /**
   * Where `transactions.used` is counted: the calendar month (Dominican time), or from the day its
   * plan, or first payment, started when that was this month, and every plan's transactions begin
   * again on the 1st. It has nothing to do with the day the plan is charged (`nextChargeOn`).
   */
  period: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }),
  /**
   * The day BillingSoft charges the plan next, `YYYY-MM-DD` (Dominican time): the day its term
   * ends and renews, if it pays by card, or the day of the month its plan started, if by transfer.
   * `null` when nothing will be charged to it: a trial, a customer a partner pays for, a plan
   * quoted with no contract, a cancelled renewal, or a term that ended unpaid.
   */
  nextChargeOn: z.iso.date().nullable(),
  users: z.object({ used: z.number(), limit: z.number().nullable() }),
  transactions: z.object({
    used: z.number(),
    included: z.number().nullable(),
    /** Beyond those included. */
    extra: z.number(),
    overageUnitPrice: z.number().nullable(),
    /** What the extra transactions cost so far this month. */
    overageAmount: z.number().nullable(),
    /** Bought transactions it has left: used once its plan's are gone, and they never expire. */
    packs: z.number().int(),
  }),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

/** `GET /api/subscription` and `GET /v1/subscription`. */
export const subscriptionResponseSchema = z.object({ subscription: subscriptionSchema });
export type SubscriptionResponse = z.infer<typeof subscriptionResponseSchema>;
