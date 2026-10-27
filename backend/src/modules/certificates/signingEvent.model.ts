import { SIGNING_OUTCOMES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * One request to sign with an Organization's private key (BILLINGSOFT_ARCHITECTURE.md §4.4): who
 * or what asked, for which document, when, and what came of it — the audit trail behind "your
 * signature was invoked". Every request is recorded, refused and failed ones too, and a signature
 * is only handed out once its record is stored. Append-only: never updated or deleted.
 */
const signingEventSchema = new Schema(
  {
    /** The certificate whose key signed, or would have; absent when none was active. */
    certificateId: { type: Schema.Types.ObjectId, ref: 'Certificate' },
    /** What was signed, e.g. an e-NCF or "semilla": the "which document". */
    documentRef: { type: String, required: true, maxlength: 200 },
    /** The SHA-256 digest presented for signing, lowercase hex. */
    digestSha256: { type: String, required: true, match: /^[0-9a-f]{64}$/ },
    /** Who or what asked: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
    actor: { type: String, required: true, maxlength: 100 },
    outcome: { type: String, enum: SIGNING_OUTCOMES, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

signingEventSchema.plugin(tenantScopedPlugin);
signingEventSchema.index({ organizationId: 1, createdAt: -1 });

export type SigningEventAttributes = InferSchemaType<typeof signingEventSchema> & TenantOwned;

export const SigningEvent = model<SigningEventAttributes>('SigningEvent', signingEventSchema);
