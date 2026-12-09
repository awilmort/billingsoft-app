import { z } from 'zod';
import { chargeKindSchema } from './billing';
import { billingIntervalSchema } from './plans';
import { ownTransferSchema } from './transfers';

/**
 * Contracts of automatic card collection through HandyPay (docs/HANDYPAY_INTEGRATION_PLAN.md): the
 * card an Organization keeps on file for its subscription, paying a charge by card, and what the
 * console sees of the integration. Amounts are Dominican pesos.
 */

/**
 * Where an Organization's card collection stands:
 * - `pending`: it was sent to HandyPay to enter a card, and has not come back confirmed;
 * - `active`: a card is on file and HandyPay charges it on schedule;
 * - `past_due`: HandyPay could not charge the card; the Organization is asked to update it;
 * - `canceled`: no card collection.
 */
export const MANDATE_STATUSES = ['pending', 'active', 'past_due', 'canceled'] as const;
export const mandateStatusSchema = z.enum(MANDATE_STATUSES);
export type MandateStatus = z.infer<typeof mandateStatusSchema>;

/** Why an Organization cannot keep a card on file (it is not charged by BillingSoft's run). */
export const COLLECTION_INELIGIBLE_REASONS = [
  'custom',
  'partner',
  'partner_customer',
  'issuer',
  'paused',
] as const;
export const collectionIneligibleReasonSchema = z.enum(COLLECTION_INELIGIBLE_REASONS);
export type CollectionIneligibleReason = z.infer<typeof collectionIneligibleReasonSchema>;

/** `GET /api/subscription/payment-method`. */
export const paymentMethodResponseSchema = z.object({
  /** False while the integration is off here: the dashboard hides everything about cards. */
  enabled: z.boolean(),
  /** Set when the Organization cannot keep a card on file. */
  ineligible: collectionIneligibleReasonSchema.nullable(),
  mandate: z
    .object({
      status: mandateStatusSchema,
      billingInterval: billingIntervalSchema,
      /** What each charge of the card is, ITBIS included. */
      amount: z.number(),
      since: z.iso.datetime(),
      /** When HandyPay could not charge it, if it is past due. */
      pastDueSince: z.iso.datetime().optional(),
    })
    .nullable(),
});
export type PaymentMethodResponse = z.infer<typeof paymentMethodResponseSchema>;

/** `POST /api/subscription/payment-method/checkout`, `…/portal` and `…/charges/:id/pay`: a link to go to. */
export const providerLinkResponseSchema = z.object({ url: z.url() });
export type ProviderLinkResponse = z.infer<typeof providerLinkResponseSchema>;

/** A charge as the Organization it is for sees it. */
export const ownChargeSchema = z.object({
  id: z.string(),
  number: z.string(),
  /** A month in arrears or in advance, a term paid by card, or transactions bought. */
  kind: chargeKindSchema,
  period: z.string(),
  total: z.number(),
  balance: z.number(),
  status: z.enum(['open', 'partial', 'paid', 'refunded']),
  dueDate: z.string(),
  overdue: z.boolean(),
  /**
   * What paying the balance by card costs: the balance plus the processor's fee, which the payer
   * pays (a transfer pays none). Only on a charge that is owed.
   */
  card: z.object({ total: z.number(), fee: z.number() }).optional(),
  /** The transfer it reported for it, if it did: waiting, confirmed or rejected. */
  transfer: ownTransferSchema.optional(),
});
export type OwnCharge = z.infer<typeof ownChargeSchema>;

/** `GET /api/subscription/charges`: the newest charges, voided ones left out; refunded ones shown. */
export const ownChargesResponseSchema = z.object({
  /** Whether it can pay a charge by card. */
  enabled: z.boolean(),
  /** Whether it can pay by transfer: the billing settings say where to send the money. */
  transferAvailable: z.boolean(),
  charges: z.array(ownChargeSchema),
});
export type OwnChargesResponse = z.infer<typeof ownChargesResponseSchema>;

// ─── Console ─────────────────────────────────────────────────────────────────

export const PROVIDER_EVENT_STATUSES = [
  'received',
  'processed',
  'ignored',
  'unmatched',
  'failed',
] as const;

export const providerEventSchema = z.object({
  id: z.string(),
  eventId: z.string(),
  type: z.string(),
  status: z.enum(PROVIDER_EVENT_STATUSES),
  /** Why it could not be applied, for an operator to act on. */
  problem: z.string().optional(),
  attempts: z.number(),
  receivedAt: z.iso.datetime(),
});
export type ProviderEvent = z.infer<typeof providerEventSchema>;

/** `GET /api/platform/billing/collections/events`: events that need someone (unmatched or failed). */
export const providerEventsResponseSchema = z.object({ items: z.array(providerEventSchema) });
export type ProviderEventsResponse = z.infer<typeof providerEventsResponseSchema>;

/** `GET /api/platform/billing/collections/health`: what the daily check found. */
export const collectionHealthSchema = z.object({
  enabled: z.boolean(),
  /** `test` or `live`, from the key's prefix. */
  mode: z.enum(['test', 'live']).nullable(),
  /** Absent when the check could not reach HandyPay. */
  account: z.object({ chargesEnabled: z.boolean(), payoutsEnabled: z.boolean() }).nullable(),
  webhook: z
    .object({ registered: z.boolean(), active: z.boolean(), consecutiveFailures: z.number() })
    .nullable(),
  problems: z.array(z.string()),
});
export type CollectionHealth = z.infer<typeof collectionHealthSchema>;

/** `POST /api/platform/billing/charges/:id/pay-link`: a card payment link for one charge. */
export const payLinkResponseSchema = z.object({
  url: z.url(),
  /** Whether it was emailed to the Organization. */
  emailed: z.boolean(),
});
export type PayLinkResponse = z.infer<typeof payLinkResponseSchema>;

export const payLinkRequestSchema = z.object({ email: z.boolean().default(true) }).strict();
export type PayLinkRequest = z.infer<typeof payLinkRequestSchema>;

// ─── Diagnostics ─────────────────────────────────────────────────────────────

/**
 * How the console tells whether HandyPay and BillingSoft agree: checks an operator runs on demand,
 * the log of every webhook delivery (what it said and what BillingSoft did with it), and a side-by-
 * side of one Organization's card subscription at both ends. Nothing here carries a key, a secret, a
 * card, or a person's name or email: it is meant to be copied into a ticket or a chat.
 */
export const DIAGNOSTIC_SEVERITIES = ['ok', 'info', 'warn', 'fail'] as const;
export const diagnosticSeveritySchema = z.enum(DIAGNOSTIC_SEVERITIES);
export type DiagnosticSeverity = z.infer<typeof diagnosticSeveritySchema>;

export const DIAGNOSTIC_AREAS = [
  'configuration',
  'webhook',
  'subscriptions',
  'payments',
  'comparison',
] as const;

export const diagnosticCheckSchema = z.object({
  id: z.string(),
  area: z.enum(DIAGNOSTIC_AREAS),
  severity: diagnosticSeveritySchema,
  title: z.string(),
  /** What was found, in numbers and names. */
  detail: z.string(),
  /** What to do about it, when it is not fine. */
  hint: z.string().optional(),
  /** Organizations it concerns, so the console can open them. */
  organizations: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});
export type DiagnosticCheck = z.infer<typeof diagnosticCheckSchema>;

export const eventTypeSeenSchema = z.object({
  type: z.string(),
  count: z.number(),
  lastAt: z.iso.datetime(),
  /** Whether BillingSoft acts on this type. */
  handled: z.boolean(),
});

/** `GET /api/platform/billing/collections/diagnostics`. */
export const diagnosticsResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  mode: z.enum(['test', 'live']).nullable(),
  /** Whether blocking an Organization with nothing paid is on. */
  enforced: z.boolean(),
  checks: z.array(diagnosticCheckSchema),
  /** What HandyPay has delivered in the last 30 days, by type. */
  eventTypes: z.array(eventTypeSeenSchema),
});
export type DiagnosticsResponse = z.infer<typeof diagnosticsResponseSchema>;

/** One delivery, as the log shows it. */
export const eventLogItemSchema = providerEventSchema.extend({
  processedAt: z.iso.datetime().optional(),
  /** What it said, in one line. */
  summary: z.string(),
  organization: z.object({ id: z.string(), name: z.string() }).optional(),
  /** What BillingSoft made of it, when it made anything. */
  result: z
    .object({
      charge: z.string().optional(),
      payment: z.string().optional(),
      paymentStatus: z.string().optional(),
      ecf: z.string().optional(),
      ecfError: z.string().optional(),
    })
    .optional(),
  /** The values of the payload that matter, and nothing personal. */
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  /** Every path of the payload and the type of what is there, never its value. */
  shape: z.array(z.string()),
});
export type EventLogItem = z.infer<typeof eventLogItemSchema>;

/** `GET /api/platform/billing/collections/events/log`. */
export const eventLogResponseSchema = z.object({
  items: z.array(eventLogItemSchema),
  types: z.array(z.string()),
  hasMore: z.boolean(),
});
export type EventLogResponse = z.infer<typeof eventLogResponseSchema>;

/** An Organization that keeps (or kept) a card with HandyPay: what the console lets it inspect. */
export const cardSubscriptionRowSchema = z.object({
  organizationId: z.string(),
  name: z.string(),
  status: mandateStatusSchema,
  billingInterval: billingIntervalSchema,
  amount: z.number(),
  paidPeriods: z.number(),
  paidThrough: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export const cardSubscriptionsResponseSchema = z.object({
  items: z.array(cardSubscriptionRowSchema),
});
export type CardSubscriptionsResponse = z.infer<typeof cardSubscriptionsResponseSchema>;

/** `GET /api/platform/billing/collections/organizations/:id`: both ends of one subscription. */
export const organizationDiagnosticSchema = z.object({
  generatedAt: z.iso.datetime(),
  organization: z.object({
    id: z.string(),
    name: z.string(),
    plan: z.string(),
    environment: z.string(),
    access: z.string(),
  }),
  billingsoft: z.object({
    mandate: z
      .object({
        status: mandateStatusSchema,
        amount: z.number(),
        billingInterval: billingIntervalSchema,
        paidPeriods: z.number(),
        subscriptionId: z.string().nullable(),
        createdAt: z.iso.datetime(),
        pastDueSince: z.iso.datetime().nullable(),
      })
      .nullable(),
    term: z
      .object({
        anchorAt: z.iso.datetime(),
        paidThrough: z.iso.datetime(),
        periods: z.number(),
        canceledAt: z.iso.datetime().nullable(),
      })
      .nullable(),
    trialEndsAt: z.iso.datetime().nullable(),
    packBalance: z.number(),
    charges: z.array(
      z.object({
        number: z.string(),
        kind: z.string(),
        status: z.string(),
        total: z.number(),
        createdAt: z.iso.datetime(),
        payment: z
          .object({
            status: z.string(),
            amount: z.number(),
            paymentRef: z.string().nullable(),
            ecf: z.string().nullable(),
            ecfError: z.string().nullable(),
          })
          .nullable(),
      }),
    ),
  }),
  /** What HandyPay says now; `error` when it could not be asked or has no such subscription. */
  handypay: z.object({
    asked: z.boolean(),
    error: z.string().optional(),
    subscription: z
      .object({
        id: z.string(),
        status: z.string(),
        amount: z.number().nullable(),
        interval: z.string().nullable(),
        currentPeriodEnd: z.iso.datetime().nullable(),
        cancelAtPeriodEnd: z.boolean(),
      })
      .nullable(),
  }),
  findings: z.array(diagnosticCheckSchema),
  events: z.array(eventLogItemSchema),
});
export type OrganizationDiagnostic = z.infer<typeof organizationDiagnosticSchema>;
