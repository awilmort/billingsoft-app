import { z } from 'zod';
import { emailSchema } from './auth';
import { documentStatusSchema } from './documents';
import { LINE_TAXES } from './ecf';
import {
  accountLockReasonSchema,
  PRICED_PLAN_IDS,
  planDiscountSchema,
  planIdSchema,
  billingIntervalSchema,
  subscriptionStatusSchema,
} from './plans';

/**
 * Contracts of the platform console's Billing section (BILLINGSOFT_ARCHITECTURE.md §4.6): the price
 * list, the charges BillingSoft makes its Organizations, the payments recorded against them, and the
 * settings that govern them. Amounts are Dominican pesos.
 */

export const pricedPlanIdSchema = z.enum(PRICED_PLAN_IDS);

/** The largest price a plan may be given: a typing slip, not a business decision, is what it stops. */
export const MAX_PLAN_PRICE = 10_000_000;

const hasAtMostCentavos = (value: number) => Math.round(value * 100) / 100 === value;

/** One plan of the price list, with what its price has been. Only a price is edited. */
export const billingPlanSchema = z.object({
  plan: pricedPlanIdSchema,
  /** What the plan costs per month before ITBIS: for subscriptions that start from now on. */
  monthlyPrice: z.number(),
  users: z.number(),
  transactions: z.number(),
  history: z.array(
    z.object({
      previous: z.number().nullable(),
      price: z.number(),
      changedAt: z.iso.datetime(),
      /** Who changed it: an operator's email, or `system` for the price it started from. */
      changedBy: z.string(),
    }),
  ),
});
export type BillingPlan = z.infer<typeof billingPlanSchema>;

/** `GET /api/platform/billing/plans`. */
export const billingPlansResponseSchema = z.object({ plans: z.array(billingPlanSchema) });
export type BillingPlansResponse = z.infer<typeof billingPlansResponseSchema>;

/**
 * `PUT /api/platform/billing/plans/:plan`. The price reaches Organizations that subscribe or change
 * plan from now on; each Organization keeps the price it contracted until it changes plan.
 */
export const setPlanPriceRequestSchema = z
  .object({
    monthlyPrice: z
      .number()
      .min(0, 'El precio no puede ser negativo.')
      .max(MAX_PLAN_PRICE, 'El precio está fuera de rango.')
      .refine(hasAtMostCentavos, 'Use a lo sumo dos decimales.'),
  })
  .strict();
export type SetPlanPriceRequest = z.infer<typeof setPlanPriceRequestSchema>;

// ─── Settings ────────────────────────────────────────────────────────────────

/** The tax charged on top of what plans cost. Services are taxable unless the law exempts them. */
export const billingTaxSchema = z.enum(LINE_TAXES);
export type BillingTax = z.infer<typeof billingTaxSchema>;

/** How charges are taxed and due, how Organizations pay, and who hears of a receipt that fails. */
export const billingSettingsSchema = z.object({
  /** Applies to the charges created from now on. */
  tax: billingTaxSchema,
  /** Days from the day a charge is created to the day it is due. */
  dueDays: z.number().int().min(0).max(90),
  /** Told when a payment's e-CF cannot be issued or DGII rejects it; empty: nobody. */
  notifyEmail: z.string(),
  /**
   * Bank, account, the reference to quote…: in every charge email, and shown to an Organization
   * that chooses to pay by transfer. Empty: transfers are not offered.
   */
  paymentInstructions: z.string().max(2000),
  /** The mobile number to send the receipt of a transfer to, so it can be confirmed. */
  receiptPhone: z.string().max(30),
});
export type BillingSettings = z.infer<typeof billingSettingsSchema>;

export const updateBillingSettingsRequestSchema = z
  .object({
    tax: billingTaxSchema,
    dueDays: z.number().int('Use un número entero.').min(0).max(90, 'Máximo 90 días.'),
    notifyEmail: z.union([z.literal(''), emailSchema]),
    paymentInstructions: z.string().trim().max(2000, 'Máximo 2000 caracteres.'),
    receiptPhone: z.string().trim().max(30, 'Máximo 30 caracteres.').optional(),
  })
  .strict();
export type UpdateBillingSettingsRequest = z.infer<typeof updateBillingSettingsRequestSchema>;

/**
 * The Organization BillingSoft issues its own e-CF from: the company's own, named by the API's
 * `DGII_DIRECTORY_RNC`, which is also the Organization Pilloto issues from (one taxpayer, one
 * Organization). It is never charged by BillingSoft.
 */
export const BILLING_ISSUER_STATES = [
  'ready',
  'not_configured',
  'not_found',
  'inactive',
  'not_production',
  'no_certificate',
] as const;
export const billingIssuerSchema = z.object({
  state: z.enum(BILLING_ISSUER_STATES),
  rnc: z.string().nullable(),
  organization: z.object({ id: z.string(), razonSocial: z.string() }).nullable(),
});
export type BillingIssuer = z.infer<typeof billingIssuerSchema>;

/** `GET`/`PUT /api/platform/billing/settings`. */
export const billingSettingsResponseSchema = z.object({
  settings: billingSettingsSchema,
  issuer: billingIssuerSchema,
});
export type BillingSettingsResponse = z.infer<typeof billingSettingsResponseSchema>;

// ─── Charges ─────────────────────────────────────────────────────────────────

/** What an Organization owes for a month (`YYYY-MM`, Dominican time): an amount to collect. */
/** `refunded`: a card charge whose payment was given back. It stays on record, owing nothing. */
export const CHARGE_STATUSES = ['open', 'partial', 'paid', 'void', 'refunded'] as const;
export const chargeStatusSchema = z.enum(CHARGE_STATUSES);
export type ChargeStatus = z.infer<typeof chargeStatusSchema>;

/** `fee`: the processor's cost of a card payment, in subscriptions agreed when it was charged apart. */
export const CHARGE_LINE_KINDS = ['plan', 'overage', 'pack', 'fee'] as const;

/**
 * What a charge is for: `monthly`, a cycle of a plan charged in advance and paid by transfer (a
 * custom contract, a partner and its customers, an Organization billed by hand), with the extra
 * transactions of the cycle before; `proration`, a partner's new customer for the rest of the
 * partner's cycle, charged at once (no longer made: they go on the partner's next monthly charge,
 * but those already made stay owed and shown); `settlement`, the
 * extra transactions of a plan that ended or was replaced, which no later `monthly` charge would
 * carry; `subscription`, a term paid in advance by card; `pack`, transactions bought by card.
 */
export const CHARGE_KINDS = ['monthly', 'proration', 'settlement', 'subscription', 'pack'] as const;
export const chargeKindSchema = z.enum(CHARGE_KINDS);
export type ChargeKind = z.infer<typeof chargeKindSchema>;

/** Charges paid by bank transfer, which an operator confirms; the others are paid by card. */
export const TRANSFER_CHARGE_KINDS = ['monthly', 'proration', 'settlement'] as const;

/**
 * The transfer charges that are for a plan still to come, which paying by card instead replaces,
 * and so are cancelled when it does. A `settlement` is for transactions already issued: it stays owed.
 */
export const REPLACEABLE_CHARGE_KINDS = ['monthly', 'proration'] as const;
export const isTransferCharge = (kind: ChargeKind): boolean =>
  (TRANSFER_CHARGE_KINDS as readonly ChargeKind[]).includes(kind);

export const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Elija un mes (AAAA-MM).');

export const billedOrganizationSchema = z.object({
  id: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
});

export const chargeLineSchema = z.object({
  kind: z.enum(CHARGE_LINE_KINDS),
  description: z.string(),
  /**
   * How many it is of: a partner's charge has one line for each plan its customers use, with the
   * number of customers on it, and one for the extra transactions at each price, with how many.
   */
  quantity: z.number().int().min(1),
  /** Net, before ITBIS, after any discount: for all `quantity` of it. */
  amount: z.number(),
  /** The discount taken off the line, and the pesos it came to. */
  discount: z
    .object({ kind: z.enum(['percent', 'amount']), value: z.number(), amount: z.number() })
    .optional(),
});
export type ChargeLine = z.infer<typeof chargeLineSchema>;

export const chargeSchema = z.object({
  id: z.string(),
  /** `COB-000001`. */
  number: z.string(),
  kind: chargeKindSchema,
  organization: billedOrganizationSchema,
  /** The month its cycle starts in. */
  period: periodSchema,
  /** `YYYY-MM-DD`: the day the cycle it charges starts, on a `monthly` charge. */
  cycleStart: z.string().optional(),
  lines: z.array(chargeLineSchema),
  subtotal: z.number(),
  tax: billingTaxSchema,
  itbis: z.number(),
  total: z.number(),
  paidAmount: z.number(),
  balance: z.number(),
  status: chargeStatusSchema,
  /** Past its due date with something still owed. */
  overdue: z.boolean(),
  /** `YYYY-MM-DD`, Dominican time. */
  dueDate: z.string(),
  notifiedAt: z.iso.datetime().optional(),
  voidedAt: z.iso.datetime().optional(),
  voidReason: z.string().optional(),
  createdAt: z.iso.datetime(),
  createdBy: z.string(),
});
export type Charge = z.infer<typeof chargeSchema>;

// ─── Payments ────────────────────────────────────────────────────────────────

export const PAYMENT_METHODS = ['transfer', 'deposit', 'cash', 'check', 'card', 'other'] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/** Methods that leave a trace to quote: a payment by one of them needs its reference. */
export const METHODS_NEEDING_REFERENCE: readonly PaymentMethod[] = ['transfer', 'deposit', 'check'];

/** How a payment reached BillingSoft: a person recorded it, or HandyPay's card collection did. */
export const PAYMENT_SOURCES = ['manual', 'handypay'] as const;

export const PAYMENT_STATUSES = ['recorded', 'reversed'] as const;

/** The e-CF issued for a payment: an E31 to the Organization for what it paid. */
export const paymentEcfSchema = z.object({
  documentId: z.string(),
  encf: z.string(),
  status: documentStatusSchema,
  /** What DGII said when it rejected it or never confirmed it, so the reason is not a mystery. */
  messages: z.array(z.object({ code: z.string().optional(), message: z.string() })).optional(),
});

export const paymentSchema = z.object({
  id: z.string(),
  charge: z.object({ id: z.string(), number: z.string() }),
  organization: z.object({ id: z.string(), razonSocial: z.string() }),
  /** Pesos received, ITBIS included. */
  amount: z.number(),
  paidAt: z.iso.datetime(),
  method: paymentMethodSchema,
  reference: z.string().optional(),
  notes: z.string().optional(),
  source: z.enum(PAYMENT_SOURCES),
  status: z.enum(PAYMENT_STATUSES),
  recordedBy: z.string().optional(),
  ecf: paymentEcfSchema.optional(),
  /** Why the e-CF could not be issued yet: the payment is kept, and the e-CF issued again. */
  ecfError: z.string().optional(),
  /** When the e-CF was emailed to the Organization. */
  emailedAt: z.iso.datetime().optional(),
  reversal: z
    .object({
      at: z.iso.datetime(),
      reason: z.string(),
      by: z.string().optional(),
      /** The credit note (E34) that cancelled the e-CF. */
      creditNote: paymentEcfSchema.optional(),
    })
    .optional(),
  createdAt: z.iso.datetime(),
});
export type Payment = z.infer<typeof paymentSchema>;

/**
 * A payment as the books of the company behind BillingSoft need it (`GET /v1/own/payments`): who
 * paid, what for, before ITBIS, and the documents it was invoiced with.
 */
export const incomePaymentSchema = z.object({
  id: z.string(),
  /** Changes with the payment (its e-CF, its reversal): where the next read starts. */
  updatedAt: z.iso.datetime(),
  customer: z.object({
    id: z.string(),
    name: z.string(),
    rnc: z.string(),
    email: z.string().optional(),
  }),
  chargeNumber: z.string(),
  /** Pesos received, ITBIS and card fee included. */
  amount: z.number(),
  paidAt: z.iso.datetime(),
  method: paymentMethodSchema,
  reference: z.string().optional(),
  /** What it paid for; `unitPrice` is before ITBIS. */
  lines: z.array(
    z.object({
      name: z.string(),
      quantity: z.number(),
      unitPrice: z.number(),
      tax: billingTaxSchema,
    }),
  ),
  /** Absent while it has none: the payment is income all the same. */
  ecf: z.object({ documentId: z.string(), encf: z.string() }).optional(),
  reversal: z
    .object({
      at: z.iso.datetime(),
      reason: z.string(),
      creditNote: z.object({ documentId: z.string(), encf: z.string() }).optional(),
    })
    .optional(),
});
export type IncomePayment = z.infer<typeof incomePaymentSchema>;

/** `GET /v1/own/payments?since=`: oldest change first, `INCOME_PAGE_SIZE` at most. */
export const INCOME_PAGE_SIZE = 100;
export const incomePaymentListResponseSchema = z.object({ payments: z.array(incomePaymentSchema) });
export type IncomePaymentListResponse = z.infer<typeof incomePaymentListResponseSchema>;

/**
 * `POST /api/platform/billing/charges/:id/payments`. The date is when the money arrived (not in the
 * future). Recording it issues its e-CF; the payment is kept even when the e-CF cannot be issued.
 */
export const recordPaymentRequestSchema = z
  .object({
    amount: z
      .number()
      .gt(0, 'Indique el monto recibido.')
      .refine(hasAtMostCentavos, 'Use a lo sumo dos decimales.'),
    paidAt: z.iso.datetime().optional(),
    method: paymentMethodSchema,
    reference: z.string().trim().max(100).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(({ method, reference }) => !METHODS_NEEDING_REFERENCE.includes(method) || !!reference, {
    path: ['reference'],
    message: 'Indique la referencia.',
  });
export type RecordPaymentRequest = z.infer<typeof recordPaymentRequestSchema>;

/** `POST /api/platform/billing/payments/:id/reverse`. */
export const reversePaymentRequestSchema = z
  .object({ reason: z.string().trim().min(5, 'Indique el motivo.').max(500) })
  .strict();
export type ReversePaymentRequest = z.infer<typeof reversePaymentRequestSchema>;

/** `POST …/charges/:id/void`. */
export const voidChargeRequestSchema = z
  .object({ reason: z.string().trim().min(5, 'Indique el motivo.').max(500) })
  .strict();
export type VoidChargeRequest = z.infer<typeof voidChargeRequestSchema>;

/** `POST /api/platform/billing/charges/generate`: one Organization's charge for a closed month. */
export const generateChargeRequestSchema = z
  .object({ organizationId: z.string().min(1, 'Elija una organización.') })
  .strict();
export type GenerateChargeRequest = z.infer<typeof generateChargeRequestSchema>;

const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ page: z.number(), pageSize: z.number(), total: z.number(), items: z.array(item) });

export const chargeListResponseSchema = pageOf(chargeSchema);
export type ChargeListResponse = z.infer<typeof chargeListResponseSchema>;

export const paymentListResponseSchema = pageOf(paymentSchema);
export type PaymentListResponse = z.infer<typeof paymentListResponseSchema>;

/** `GET …/charges/:id`: the charge and the payments recorded against it. */
export const chargeDetailResponseSchema = z.object({
  charge: chargeSchema,
  payments: z.array(paymentSchema),
});
export type ChargeDetailResponse = z.infer<typeof chargeDetailResponseSchema>;

/**
 * `POST …/charges/generate`: makes the charges an Organization's cycles that have started are
 * owed, as the run does for everyone; `charge` is the latest, `created` is false when there was
 * nothing new.
 */
export const generateChargeResponseSchema = z.object({
  charge: chargeSchema.nullable(),
  created: z.boolean(),
  /** Why no charge was made. */
  reason: z.enum(['exists', 'nothing_to_charge', 'not_chargeable']).optional(),
});
export type GenerateChargeResponse = z.infer<typeof generateChargeResponseSchema>;

/** `POST …/charges/run`: what the run did: the cycles that had started and had no charge. */
export const runBillingResponseSchema = z.object({
  created: z.number(),
  existing: z.number(),
  skipped: z.number(),
  failed: z.number(),
});
export type RunBillingResponse = z.infer<typeof runBillingResponseSchema>;

/** `POST …/payments/:id/*` and `…/charges/:id/payments`: the payment as it stands. */
export const paymentResponseSchema = z.object({ payment: paymentSchema, charge: chargeSchema });
export type PaymentResponse = z.infer<typeof paymentResponseSchema>;

// ─── Overview and Organizations ──────────────────────────────────────────────

/**
 * What an Organization asked of BillingSoft that an operator has to answer: a custom plan (assign
 * it, or decline), to cancel a plan that is not on a card (end it), or a transfer it says it made
 * (confirm it in the bank, or reject it). `GET …/requests`.
 */
export const BILLING_REQUEST_KINDS = ['custom_plan', 'cancellation', 'transfer'] as const;
export const billingRequestSchema = z.object({
  kind: z.enum(BILLING_REQUEST_KINDS),
  organization: billedOrganizationSchema,
  requestedAt: z.iso.datetime(),
  /** For a custom plan, the monthly transactions it asked for. */
  transactions: z.number().int().optional(),
  /** For a transfer, which one to confirm in the bank, and the charge it pays. */
  transfer: z
    .object({
      id: z.string(),
      amount: z.number(),
      charge: z.object({ id: z.string(), number: z.string(), dueDate: z.string() }),
    })
    .optional(),
});
export type BillingRequest = z.infer<typeof billingRequestSchema>;

/** Oldest first: the one that has waited longest. */
export const billingRequestsResponseSchema = z.object({ requests: z.array(billingRequestSchema) });
export type BillingRequestsResponse = z.infer<typeof billingRequestsResponseSchema>;

/** `GET …/overview`: how collection is going, and what is blocking it. */
export const billingOverviewSchema = z.object({
  /** The current month, `YYYY-MM`. */
  period: periodSchema,
  outstanding: z.object({ balance: z.number(), count: z.number() }),
  overdue: z.object({ balance: z.number(), count: z.number() }),
  collectedThisMonth: z.object({ amount: z.number(), count: z.number() }),
  ecf: z.object({
    /** Payments recorded whose e-CF is not issued. */
    notIssued: z.number(),
    /** Payments whose e-CF DGII rejected or never confirmed. */
    needAttention: z.number(),
  }),
  /** Requests waiting for an operator: see `billingRequestSchema`. */
  requests: z.number().int(),
  issuer: billingIssuerSchema,
});
export type BillingOverview = z.infer<typeof billingOverviewSchema>;

/** Why an Organization cannot issue, as the console shows it: who locked it, and what they wrote. */
export const accountLockSchema = z.object({
  reason: accountLockReasonSchema,
  at: z.iso.datetime(),
  by: z.string().optional(),
  note: z.string().optional(),
});
export type AccountLock = z.infer<typeof accountLockSchema>;

/** An Organization as the Billing section lists it: what it pays, and what it owes. */
export const billingOrganizationSchema = z.object({
  id: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
  plan: planIdSchema,
  billingInterval: billingIntervalSchema,
  /** What it contracted per month; absent on a custom plan. */
  contractedPrice: z.number().optional(),
  discount: planDiscountSchema.optional(),
  billingEmail: z.string().optional(),
  /** Where its charges and receipts go: the billing email, its own, or its owner's. */
  contactEmail: z.string().optional(),
  paused: z.boolean(),
  /** It pays by bank transfer, chosen by it or by an operator: its charges are confirmed by hand. */
  manual: z.boolean(),
  /** Why it cannot issue, when it cannot for a transfer that was not confirmed or by an operator. */
  lock: accountLockSchema.optional(),
  isActive: z.boolean(),
  /** Why the run does not charge it, when it does not (`card`: it pays by card, in advance). */
  notCharged: z.enum(['trial', 'custom', 'partner_customer', 'issuer', 'card']).optional(),
  /** Where it stands when BillingSoft charges it by card, in advance; absent otherwise. */
  access: subscriptionStatusSchema.optional(),
  /** When what it paid for ends. */
  paidThrough: z.iso.datetime().optional(),
  /** It asked to cancel its plan and an operator is to end it (it is not on a card). */
  cancellationRequestedAt: z.iso.datetime().optional(),
  /** When it asked for a custom plan, if an operator has yet to answer: the size it asked for. */
  customPlanRequest: z
    .object({ transactions: z.number().int(), requestedAt: z.iso.datetime() })
    .optional(),
  /** Transactions it bought and has left. */
  packs: z.number().int(),
  balance: z.number(),
});
export type BillingOrganization = z.infer<typeof billingOrganizationSchema>;

export const billingOrganizationListResponseSchema = pageOf(billingOrganizationSchema);
export type BillingOrganizationListResponse = z.infer<typeof billingOrganizationListResponseSchema>;

/** `PATCH …/organizations/:id`: where its charges go, and whether the monthly run charges it. */
export const updateBillingOrganizationRequestSchema = z
  .object({
    billingEmail: z.union([z.literal(''), emailSchema]),
    paused: z.boolean(),
    manual: z.boolean(),
  })
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, 'Indique al menos un cambio.');
export type UpdateBillingOrganizationRequest = z.infer<
  typeof updateBillingOrganizationRequestSchema
>;

// ─── Price changes ───────────────────────────────────────────────────────────

/**
 * A change of the price list announced to the Organizations already subscribed: they are told at
 * least `PRICE_CHANGE_MIN_NOTICE_DAYS` ahead and confirm the new price with a new subscription; on
 * `effectiveOn` the list takes it, and a subscription not confirmed stops renewing.
 */
export const PRICE_CHANGE_STATUSES = ['scheduled', 'applied', 'canceled'] as const;

const pricesSchema = z.object({
  essential: z.number().min(0),
  pro: z.number().min(0),
  max: z.number().min(0),
  business: z.number().min(0),
  scale: z.number().min(0),
  partner: z.number().min(0),
});

export const priceChangeSchema = z.object({
  id: z.string(),
  /** `YYYY-MM-DD`. */
  effectiveOn: z.string(),
  /** Monthly price per plan, pesos before ITBIS. */
  prices: pricesSchema,
  status: z.enum(PRICE_CHANGE_STATUSES),
  announcedAt: z.iso.datetime().optional(),
  appliedAt: z.iso.datetime().optional(),
  createdBy: z.string(),
  createdAt: z.iso.datetime(),
  /** Organizations whose subscription it changes, and how many already confirmed the new price. */
  affected: z.number().int(),
  authorized: z.number().int(),
});
export type PriceChange = z.infer<typeof priceChangeSchema>;

export const createPriceChangeRequestSchema = z
  .object({
    effectiveOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Elija una fecha.'),
    prices: pricesSchema,
  })
  .strict();
export type CreatePriceChangeRequest = z.infer<typeof createPriceChangeRequestSchema>;

/** `GET /api/platform/billing/price-changes`: the pending one first, then the history. */
export const priceChangesResponseSchema = z.object({ changes: z.array(priceChangeSchema) });
export type PriceChangesResponse = z.infer<typeof priceChangesResponseSchema>;

/**
 * `POST …/organizations/:id/grant` — an operator gives an Organization time it did not pay for (a
 * courtesy, a payment received some other way, a mistake made right): its paid term is extended by
 * `days`, from today or from the day it ends, whichever is later. Recorded with the reason.
 */
export const grantTermRequestSchema = z
  .object({
    days: z
      .number()
      .int('Use un número entero.')
      .min(1, 'Al menos 1 día.')
      .max(366, 'Máximo 366 días.'),
    reason: z.string().trim().min(3, 'Indique el motivo.').max(200),
  })
  .strict();
export type GrantTermRequest = z.infer<typeof grantTermRequestSchema>;
