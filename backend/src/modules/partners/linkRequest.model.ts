import { LINK_REQUEST_STATUSES } from '@billingsoft/shared';
import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

/**
 * A partner's request to manage an Organization that already exists (BILLINGSOFT_ARCHITECTURE.md
 * §6.4). Global, not tenant-scoped: it is between two Organizations, so every query names the side
 * it is read from.
 */
const linkRequestSchema = new Schema(
  {
    partnerId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    rnc: { type: String, required: true },
    /** The partner's identifier for it, which the Organization takes when it is linked. */
    externalRef: { type: String, required: true, trim: true, maxlength: 100 },
    status: { type: String, enum: LINK_REQUEST_STATUSES, required: true, default: 'pending' },
    expiresAt: { type: Date, required: true },
    requestedBy: { type: String, required: true, maxlength: 100 },
    decidedBy: { type: String, maxlength: 100 },
    decidedAt: { type: Date },
  },
  { timestamps: true },
);
linkRequestSchema.index(
  { organizationId: 1, partnerId: 1 },
  { name: 'one_pending', unique: true, partialFilterExpression: { status: 'pending' } },
);

export type LinkRequestAttributes = InferSchemaType<typeof linkRequestSchema>;
export type LinkRequestDocument = HydratedDocument<LinkRequestAttributes>;

export const LinkRequestModel = model('LinkRequest', linkRequestSchema);
