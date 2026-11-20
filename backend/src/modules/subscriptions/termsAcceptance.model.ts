import { model, Schema, type InferSchemaType } from 'mongoose';

export const TERMS_CONTEXTS = ['signup', 'subscribe', 'pack', 'price_change', 'login'] as const;

/**
 * The record of someone accepting the terms and conditions for an Organization: which version,
 * when, who and from where, and what they were doing. Append-only: it is the evidence that the
 * Organization agreed to the prices, the recurring billing and the card fee it is charged.
 * Global, with an explicit `organizationId`.
 */
const termsAcceptanceSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    /** Absent at sign-up, before the administrator has an account. */
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    version: { type: String, required: true },
    context: { type: String, enum: TERMS_CONTEXTS, required: true },
    acceptedAt: { type: Date, required: true },
    ip: { type: String, maxlength: 64 },
    userAgent: { type: String, maxlength: 300 },
  },
  { timestamps: false },
);

termsAcceptanceSchema.index({ organizationId: 1, acceptedAt: -1 });

export type TermsAcceptanceAttributes = InferSchemaType<typeof termsAcceptanceSchema>;
export const TermsAcceptance = model('TermsAcceptance', termsAcceptanceSchema);
