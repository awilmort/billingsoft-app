import { DELIVERY_STATUSES, DELIVERY_TARGETS } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from '../documents/retention';

/**
 * Sending the Organization's commercial approval of a received document (its signed ACECF,
 * implementation plan 7.2) to one of its two recipients: DGII, and the document's issuer. Tried at
 * once, then again with growing delays until it is delivered, refused, or 72 hours have passed
 * (approvals.service.ts). The record that the copy DGII requires was sent: retained, and changed
 * only in where it stands (retention.ts).
 */
const approvalDeliverySchema = new Schema(
  {
    receivedDocumentId: { type: Schema.Types.ObjectId, ref: 'ReceivedDocument', required: true },
    target: { type: String, enum: DELIVERY_TARGETS, required: true },
    status: { type: String, enum: DELIVERY_STATUSES, required: true, default: 'pending' },
    attempts: { type: Number, required: true, default: 0 },
    /** Since when it is being tried: given up 72 hours later (reset by a person's retry). */
    pendingSince: { type: Date, required: true },
    /** When it is due another attempt; only while pending. */
    nextAttemptAt: { type: Date },
    lastAttemptAt: { type: Date },
    deliveredAt: { type: Date },
    /** What the recipient answered last, or why it could not be reached. */
    messages: { type: [String], default: [] },
    retainUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

approvalDeliverySchema.plugin(tenantScopedPlugin);
approvalDeliverySchema.plugin(retainedPlugin, {
  mutablePaths: [
    'status',
    'attempts',
    'pendingSince',
    'nextAttemptAt',
    'lastAttemptAt',
    'deliveredAt',
    'messages',
  ],
});
approvalDeliverySchema.index(
  { organizationId: 1, receivedDocumentId: 1, target: 1 },
  { unique: true },
);
// The delivery job's search for what is due, across Organizations.
approvalDeliverySchema.index({ status: 1, nextAttemptAt: 1 });

export type ApprovalDeliveryAttributes = InferSchemaType<typeof approvalDeliverySchema> &
  TenantOwned;

export const ApprovalDelivery = model<ApprovalDeliveryAttributes>(
  'ApprovalDelivery',
  approvalDeliverySchema,
);
