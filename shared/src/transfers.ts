import { z } from 'zod';
import { acceptTermsSchema, quoteSchema } from './prepaid';
import { billingIntervalSchema, offeredPlanIdSchema } from './plans';

/**
 * Paying by bank transfer (BILLINGSOFT_ARCHITECTURE.md §4.6). An Organization chooses it instead of
 * a card, is shown where to send the money and where to send the receipt, and says it did. It works
 * from then on: nobody can see the bank from here, so an operator confirms the transfer by hand, and
 * an Organization whose transfer is not confirmed within a few days of the charge's due date is
 * locked (`TRANSFER_OVERDUE_LOCK_DAYS`). Offered once the billing settings say where to pay.
 */

/** Where a transfer an Organization reported stands: waiting for an operator, or answered. */
export const TRANSFER_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const transferRequestStatusSchema = z.enum(TRANSFER_REQUEST_STATUSES);
export type TransferRequestStatus = z.infer<typeof transferRequestStatusSchema>;

/** `GET /api/subscription/transfer`: how to pay by transfer. */
export const transferInstructionsResponseSchema = z.object({
  /** False until the billing settings say where to pay: transfers are not offered. */
  available: z.boolean(),
  /** Bank, account, the reference to quote…, as an operator wrote it. */
  instructions: z.string(),
  /** The mobile number to send the receipt to. */
  receiptPhone: z.string(),
});
export type TransferInstructionsResponse = z.infer<typeof transferInstructionsResponseSchema>;

/** `GET /api/subscription/transfer/quote`: what subscribing to the plan by transfer comes to. */
export const transferQuoteQuerySchema = z.object({
  plan: offeredPlanIdSchema.optional(),
  billingInterval: billingIntervalSchema.optional(),
});
export const transferQuoteResponseSchema = z.object({
  plan: offeredPlanIdSchema,
  billingInterval: billingIntervalSchema,
  /** The plan's price and ITBIS: a transfer has no card fee. */
  quote: quoteSchema,
});
export type TransferQuoteResponse = z.infer<typeof transferQuoteResponseSchema>;

/**
 * `POST /api/subscription/transfer`: it subscribes to the plan, to pay by transfer. The plan starts
 * today and is charged in full (nothing is prorated); the card subscription it had, if any, is
 * ended; and the charge is reported as paid, for an operator to confirm.
 */
export const startTransferRequestSchema = z
  .object({
    plan: offeredPlanIdSchema.optional(),
    billingInterval: billingIntervalSchema.optional(),
    acceptTerms: acceptTermsSchema,
  })
  .strict();
export type StartTransferRequest = z.infer<typeof startTransferRequestSchema>;

/** A transfer an Organization reported, as it sees it. */
export const ownTransferSchema = z.object({
  status: transferRequestStatusSchema,
  requestedAt: z.iso.datetime(),
  /** Why an operator rejected it. */
  reason: z.string().optional(),
});
export type OwnTransfer = z.infer<typeof ownTransferSchema>;

/** `POST /api/subscription/transfer` and `…/charges/:id/transfer`: the transfer now waiting. */
export const transferReportedResponseSchema = z.object({ transfer: ownTransferSchema });
export type TransferReportedResponse = z.infer<typeof transferReportedResponseSchema>;

/** `POST /api/platform/billing/transfers/:id/approve`: the transfer is found in the bank. */
export const approveTransferRequestSchema = z
  .object({
    /** What the bank calls it: a transfer needs its reference to be recorded. */
    reference: z.string().trim().min(1, 'Indique la referencia.').max(100),
    /** The day the money arrived; today when left out. */
    paidAt: z.iso.datetime().optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type ApproveTransferRequest = z.infer<typeof approveTransferRequestSchema>;

/** `POST /api/platform/billing/transfers/:id/reject`: it is not in the bank; the reason is sent. */
export const rejectTransferRequestSchema = z
  .object({ reason: z.string().trim().min(5, 'Indique el motivo.').max(500) })
  .strict();
export type RejectTransferRequest = z.infer<typeof rejectTransferRequestSchema>;

/** `POST /api/platform/billing/organizations/:id/lock`: an operator locks it, with the reason. */
export const lockOrganizationRequestSchema = z
  .object({ note: z.string().trim().max(500).optional() })
  .strict();
export type LockOrganizationRequest = z.infer<typeof lockOrganizationRequestSchema>;
