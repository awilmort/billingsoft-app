import { z } from 'zod';
import { ecfTypeSchema } from './dgii';
import { ecfTextSchema } from './ecf';

/**
 * Contracts of received documents and commercial approval (implementation plans 7.1–7.2;
 * BILLINGSOFT_ARCHITECTURE.md §3.4; DGII's "Formato Aprobación Comercial" v1.0): the e-CFs other
 * issuers sent the Organization, `/api/received`, and a buyer's conformity, or not, with a document.
 */

/** A buyer's decision on a document (`Estado` 1 or 2 of an ACECF). */
export const APPROVAL_DECISIONS = ['approved', 'rejected'] as const;
export const approvalDecisionSchema = z.enum(APPROVAL_DECISIONS);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

/** Where a decision is sent: to DGII, and to the document's issuer. */
export const DELIVERY_TARGETS = ['dgii', 'issuer'] as const;
export const deliveryTargetSchema = z.enum(DELIVERY_TARGETS);
export type DeliveryTarget = z.infer<typeof deliveryTargetSchema>;

/**
 * Where sending a decision stands: `pending` (being tried, and tried again after a failure),
 * `delivered`, `refused` by its recipient (final), or `failed` after trying for 72 hours.
 */
export const DELIVERY_STATUSES = ['pending', 'delivered', 'refused', 'failed'] as const;
export const deliveryStatusSchema = z.enum(DELIVERY_STATUSES);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

/** The inbox's filter: documents still awaiting a decision, or decided one way. */
export const RECEIVED_FILTERS = ['undecided', ...APPROVAL_DECISIONS] as const;
export const receivedFilterSchema = z.enum(RECEIVED_FILTERS);
export type ReceivedFilter = z.infer<typeof receivedFilterSchema>;

export const receivedDocumentSummarySchema = z.object({
  id: z.string(),
  type: ecfTypeSchema,
  encf: z.string(),
  issuerRnc: z.string(),
  issuerName: z.string(),
  /** `YYYY-MM-DD`. */
  issuedOn: z.string(),
  /** `MontoTotal`, DOP. */
  total: z.string(),
  receivedAt: z.iso.datetime(),
  /** The Organization's decision on it, once taken. */
  decision: approvalDecisionSchema.nullable(),
});
export type ReceivedDocumentSummary = z.infer<typeof receivedDocumentSummarySchema>;

/** Sending the decision to one recipient. */
export const deliverySchema = z.object({
  target: deliveryTargetSchema,
  status: deliveryStatusSchema,
  attempts: z.number(),
  lastAttemptAt: z.iso.datetime().optional(),
  nextAttemptAt: z.iso.datetime().optional(),
  deliveredAt: z.iso.datetime().optional(),
  /** What the recipient answered last, or why it could not be reached. */
  messages: z.array(z.string()),
});
export type Delivery = z.infer<typeof deliverySchema>;

export const receivedDocumentDetailSchema = receivedDocumentSummarySchema.extend({
  itbisTotal: z.string().optional(),
  /** The NCF it modifies, e.g. a note's. */
  referencedNcf: z.string().optional(),
  securityCode: z.string(),
  fileName: z.string(),
  approval: z
    .object({
      decision: approvalDecisionSchema,
      reason: z.string().optional(),
      decidedAt: z.iso.datetime(),
      /** The name of the user who decided. */
      decidedBy: z.string(),
    })
    .nullable(),
  /** DGII's first, then the issuer's; none before a decision. */
  deliveries: z.array(deliverySchema),
});
export type ReceivedDocumentDetail = z.infer<typeof receivedDocumentDetailSchema>;

/** `GET /api/received?page=&filter=&q=` — newest first. */
export const receivedDocumentListResponseSchema = z.object({
  documents: z.array(receivedDocumentSummarySchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type ReceivedDocumentListResponse = z.infer<typeof receivedDocumentListResponseSchema>;

/** `GET /api/received/:id`, and the answer to deciding on it or retrying a delivery. */
export const receivedDocumentResponseSchema = z.object({ document: receivedDocumentDetailSchema });
export type ReceivedDocumentResponse = z.infer<typeof receivedDocumentResponseSchema>;

/**
 * `POST /api/received/:id/decision` — approves the document, or rejects it with its reason, as
 * DGII's ACECF carries it (at most 250 characters).
 */
export const decideRequestSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approved') }),
  z.object({
    decision: z.literal('rejected'),
    reason: ecfTextSchema(250, 'Indique el motivo del rechazo.'),
  }),
]);
export type DecideRequest = z.infer<typeof decideRequestSchema>;

/** A buyer's decision on a document the Organization issued, as its detail shows it. */
export const buyerApprovalSchema = z.object({
  decision: approvalDecisionSchema,
  reason: z.string().optional(),
  /** As the buyer stated it: `dd-MM-yyyy HH:mm:ss`, Dominican time. */
  decidedAt: z.string(),
  receivedAt: z.iso.datetime(),
});
export type BuyerApprovalSummary = z.infer<typeof buyerApprovalSchema>;
