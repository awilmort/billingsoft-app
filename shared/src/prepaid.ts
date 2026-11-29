import { z } from 'zod';
import { offeredPlanIdSchema, billingIntervalSchema } from './plans';

/**
 * How an Organization BillingSoft charges directly pays: in advance, by card, on the day it
 * subscribed, every month (or every year) after. Nothing is prorated and nothing is billed in
 * arrears. Without a paid term, or a trial that has not ended, BillingSoft does not issue for it;
 * the transactions its plan includes are what it can issue each month, and more are bought, paid
 * first, in packs that never expire. See docs/HANDYPAY_INTEGRATION_PLAN.md.
 */

/**
 * Days after a paid term ends in which an Organization whose renewal failed keeps working while its
 * card is retried and it is asked to fix it. After them it is locked until a payment arrives.
 */
export const PAST_DUE_GRACE_DAYS = 3;

/** The shares of its transactions at which an Organization is warned, in order. */
export const QUOTA_WARNING_LEVELS = [80, 90, 100] as const;
export type QuotaWarningLevel = (typeof QUOTA_WARNING_LEVELS)[number];

/**
 * The most documents an Organization may issue to production during its free trial, whatever its
 * plan includes. Documents issued to DGII's test and certification environments have no legal value
 * and are not limited, so certification can be completed on the trial.
 */
export const TRIAL_MAX_DOCUMENTS = 20;

/**
 * What a partner may do while its trial lasts, so it can test the integration and no more: it may
 * issue `PARTNER_TRIAL_MAX_DOCUMENTS` documents to production for its own use (the ones it sends
 * its customers), have at most `PARTNER_TRIAL_MAX_TENANTS` customers, and each customer may issue
 * `PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT` to production: the partner's documents and its
 * customers' are limited apart. Test and certification documents are not limited. The customers
 * are on trial for as long as the partner is; when the trial ends unpaid they are locked with it,
 * and the partner can end it at any time by starting to pay.
 */
export const PARTNER_TRIAL_MAX_TENANTS = 3;
export const PARTNER_TRIAL_MAX_DOCUMENTS = 20;
export const PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT = 10;

/**
 * A customer a partner adds part-way through the partner's cycle is charged for the days left in
 * it, prorated: at once, in a charge of its own, when `PRORATION_MIN_DAYS` or more are left, and on
 * the partner's next monthly charge when fewer are. Its full plan starts with that next charge,
 * and it has all the transactions of its plan from the day it is added, as the partner's cycle is
 * the one they are counted in.
 */
export const PRORATION_MIN_DAYS = 15;

/** The fewest and the most transactions one pack holds. A card payment has a fixed cost of its own. */
export const MIN_PACK_TRANSACTIONS = 20;
export const MAX_PACK_TRANSACTIONS = 10_000;

/**
 * Days after a charge to pay by transfer is due that it may stay unpaid before its Organization is
 * locked: an operator confirms transfers by hand, and a few days are for the customer to send the
 * receipt and for that to be looked at. The charge's due date itself is set in the billing settings.
 */
export const TRANSFER_OVERDUE_LOCK_DAYS = 3;

/** How far ahead of a price change its Organizations must be told. */
export const PRICE_CHANGE_MIN_NOTICE_DAYS = 30;

/**
 * The version of the terms and conditions an Organization accepts, named by the day it took effect.
 * Changing the text changes this, and every Organization is asked to accept again.
 */
export const TERMS_VERSION = '2026-11-29';

/** What a person agrees to by ticking the box: it must be `true`. */
export const acceptTermsSchema = z.literal(true, {
  error: 'Debe aceptar los términos y condiciones para continuar.',
});

/** One line of what a card payment comes to. */
export const quoteLineSchema = z.object({
  kind: z.enum(['plan', 'pack', 'fee']),
  description: z.string(),
  /** Net, before ITBIS. */
  amount: z.number(),
});

/** What a card payment comes to: the product, the fee the card processor charges, ITBIS and the total. */
export const quoteSchema = z.object({
  lines: z.array(quoteLineSchema),
  subtotal: z.number(),
  itbis: z.number(),
  total: z.number(),
});
export type Quote = z.infer<typeof quoteSchema>;

/**
 * `GET /api/subscription/payment-method/quote` — what subscribing to `plan` and `billingInterval`
 * costs now, and when it renews.
 */
export const checkoutQuoteQuerySchema = z.object({
  plan: offeredPlanIdSchema.optional(),
  billingInterval: billingIntervalSchema.optional(),
});
export const checkoutQuoteResponseSchema = z.object({
  plan: offeredPlanIdSchema,
  billingInterval: billingIntervalSchema,
  quote: quoteSchema,
  /** `YYYY-MM-DD`: the day it is charged now (today, or the day the paid term ends). */
  firstChargeOn: z.string(),
  /** The card is charged when it is entered: nothing waits for a term already paid for to end. */
  chargedNow: z.boolean(),
  /** The day of the month it renews on. */
  renewalDay: z.number().int(),
  /** Set when a price change is why it is asking: the old price and the new one. */
  priceChange: z.object({ effectiveOn: z.string() }).nullable(),
});
export type CheckoutQuoteResponse = z.infer<typeof checkoutQuoteResponseSchema>;

/** `POST /api/subscription/payment-method/checkout`. */
export const startCheckoutRequestSchema = z
  .object({
    plan: offeredPlanIdSchema.optional(),
    billingInterval: billingIntervalSchema.optional(),
    acceptTerms: acceptTermsSchema,
    /** Re-authorizing at the price a price change announced. */
    priceChange: z.boolean().optional(),
  })
  .strict();
export type StartCheckoutRequest = z.infer<typeof startCheckoutRequestSchema>;

/** `GET /api/subscription/packs/quote?quantity=`. */
export const packQuantitySchema = z.coerce
  .number()
  .int('Use un número entero.')
  .min(MIN_PACK_TRANSACTIONS, `Compre al menos ${MIN_PACK_TRANSACTIONS} transacciones.`)
  .max(MAX_PACK_TRANSACTIONS, `Máximo ${MAX_PACK_TRANSACTIONS} transacciones por compra.`);
export const packQuoteQuerySchema = z.object({ quantity: packQuantitySchema });
export const packQuoteResponseSchema = z.object({
  quantity: z.number().int(),
  /** What one transaction costs, before ITBIS. */
  unitPrice: z.number(),
  quote: quoteSchema,
});
export type PackQuoteResponse = z.infer<typeof packQuoteResponseSchema>;

/** `GET /api/subscription/packs/:orderId`: whether a purchase has been paid and credited. */
export const packOrderResponseSchema = z.object({
  status: z.enum(['pending', 'paid']),
  quantity: z.number().int(),
});
export type PackOrderResponse = z.infer<typeof packOrderResponseSchema>;

/** `POST /api/subscription/packs`. */
export const buyPackRequestSchema = z
  .object({ quantity: packQuantitySchema, acceptTerms: acceptTermsSchema })
  .strict();
export type BuyPackRequest = z.infer<typeof buyPackRequestSchema>;

/** `POST /api/subscription/terms`: an Organization accepts the current terms. */
export const acceptTermsRequestSchema = z.object({ acceptTerms: acceptTermsSchema }).strict();

/**
 * How much of what it may issue an Organization has used, as a share: its plan's transactions, the
 * ones it issued beyond them (paid from packs) and the packs it has left make up all it could issue
 * this period. 0 when nothing is limited.
 */
export function usageShare(used: number, included: number, packs: number): number {
  const beyond = Math.max(0, used - included);
  const capacity = included + beyond + packs;
  return capacity > 0 ? (used / capacity) * 100 : 0;
}

/** The highest warning level reached (80, 90 or 100), or 0 below the first. */
export function warningLevelOf(share: number): 0 | QuotaWarningLevel {
  return QUOTA_WARNING_LEVELS.findLast((level) => share >= level) ?? 0;
}
