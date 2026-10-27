import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * An integrator's credential for one Organization (implementation plan 11.1;
 * BILLINGSOFT_ARCHITECTURE.md §6.2): several may be active at once, so a key can be replaced
 * without a gap, and each is revoked on its own. Global, not tenant-scoped: it is looked up by key
 * before any tenant context exists, and that lookup is what establishes it.
 */
const apiClientSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    /** What the key is for ("Pilloto, production"). */
    name: { type: String, required: true, trim: true, maxlength: 80, default: 'API key' },
    /** `hashToken` of the key; the key itself is shown once and never stored. */
    keyHash: { type: String, required: true, unique: true },
    /** The visible start of the key (`bs_test_AbCd`), to tell keys apart in lists and logs. */
    prefix: { type: String, required: true, default: '' },
    isActive: { type: Boolean, required: true, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
  },
  { timestamps: true },
);

export type ApiClientAttributes = InferSchemaType<typeof apiClientSchema>;

export const ApiClient = model('ApiClient', apiClientSchema);
