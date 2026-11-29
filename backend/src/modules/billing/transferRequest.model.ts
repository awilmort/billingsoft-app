import { TRANSFER_REQUEST_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType, type Types } from 'mongoose';

/**
 * An Organization says it paid a charge by bank transfer (BILLINGSOFT_ARCHITECTURE.md §4.6). Nobody
 * can see the bank from here, so an operator checks the transfer against the account and confirms
 * it, which records the payment, or rejects it, saying why. Until then the charge stays owing, and
 * the Organization keeps working until it is overdue (`locks.ts`). Global: the platform's own books.
 */
const transferRequestSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    chargeId: { type: Schema.Types.ObjectId, ref: 'BillingCharge', required: true },
    /** What the charge still owed when it said it paid: ITBIS included. */
    amount: { type: Number, required: true, min: 0.01 },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: TRANSFER_REQUEST_STATUSES, required: true, default: 'pending' },
    decidedAt: { type: Date },
    /** The operator who confirmed or rejected it, or whose payment on the charge settled it. */
    decidedBy: { type: String, trim: true },
    /** Why it was rejected: what the Organization is told. */
    reason: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true },
);

// A charge has at most one transfer waiting to be looked at.
transferRequestSchema.index(
  { chargeId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);
transferRequestSchema.index({ status: 1, createdAt: 1 });

export type TransferRequestAttributes = InferSchemaType<typeof transferRequestSchema>;

export const TransferRequest = model('TransferRequest', transferRequestSchema);

/**
 * Marks the transfers waiting on `chargeId` as confirmed: its payment was recorded, by whoever (an
 * operator's approval, or one recorded straight on the charge). Called once the charge is paid.
 */
export async function settleTransfers(chargeId: Types.ObjectId, by: string, now: Date) {
  await TransferRequest.updateMany(
    { chargeId, status: 'pending' },
    { $set: { status: 'approved', decidedBy: by, decidedAt: now } },
  );
}

/** A charge cancelled has nothing to confirm: the transfers waiting on it are closed. */
export async function closeTransfers(chargeId: Types.ObjectId, now: Date) {
  await TransferRequest.updateMany(
    { chargeId, status: 'pending' },
    { $set: { status: 'rejected', reason: 'El cobro fue anulado.', decidedAt: now } },
  );
}
