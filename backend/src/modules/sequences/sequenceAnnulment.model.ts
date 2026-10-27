import { DGII_ENVIRONMENTS, ECF_TYPES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from '../documents/retention';

/**
 * `annulled`: DGII confirmed the cancellation. `needs_review`: DGII processed it but its answer
 * does not confirm every number (a partial cancellation, or wording BillingSoft does not recognize):
 * the numbers stay reserved, unusable, until a person checks with DGII.
 */
export const ANNULMENT_OUTCOMES = ['annulled', 'needs_review'] as const;

const rangeSchema = new Schema(
  {
    documentType: { type: String, enum: ECF_TYPES, required: true },
    from: { type: Number, required: true },
    to: { type: Number, required: true },
  },
  { _id: false },
);

/**
 * One cancellation of e-NCFs at DGII (ANECF, implementation plan 4.2): the signed document exactly
 * as sent and DGII's answer. A fiscal record: retained, never changed or deleted.
 */
const sequenceAnnulmentSchema = new Schema(
  {
    environment: { type: String, enum: DGII_ENVIRONMENTS, required: true },
    ranges: { type: [rangeSchema], required: true },
    /** How many e-NCFs it cancels (`CantidadeNCFAnulados`). */
    count: { type: Number, required: true, min: 1 },
    fileName: { type: String, required: true },
    /** The signed ANECF, as sent. */
    xml: { type: String, required: true },
    dgiiResponse: {
      code: { type: String },
      name: { type: String },
      messages: { type: [String], default: [] },
    },
    outcome: { type: String, enum: ANNULMENT_OUTCOMES, required: true },
    /** Who or what asked: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
    annulledBy: { type: String, required: true, maxlength: 100 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

sequenceAnnulmentSchema.plugin(tenantScopedPlugin);
sequenceAnnulmentSchema.plugin(retainedPlugin, { mutablePaths: [] });
sequenceAnnulmentSchema.index({ organizationId: 1, createdAt: -1 });

export type SequenceAnnulmentAttributes = InferSchemaType<typeof sequenceAnnulmentSchema> &
  TenantOwned;

export const SequenceAnnulment = model<SequenceAnnulmentAttributes>(
  'SequenceAnnulment',
  sequenceAnnulmentSchema,
);
