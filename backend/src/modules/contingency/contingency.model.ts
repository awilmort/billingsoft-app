import { CONTINGENCY_KINDS, CONTINGENCY_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * A period of contingency of one Organization (implementation plan 9.1; BILLINGSOFT_ARCHITECTURE.md
 * §3.7): either offline signing, opened by BillingSoft when DGII cannot be reached while issuing and
 * closed once everything issued in it has reached DGII, or a notified contingency the Organization
 * declares, ends and regularizes. Never deleted: it is the record of why documents were issued as
 * they were.
 */
const contingencySchema = new Schema(
  {
    kind: { type: String, enum: CONTINGENCY_KINDS, required: true },
    status: { type: String, enum: CONTINGENCY_STATUSES, required: true, default: 'active' },
    /** Offline signing: when DGII was first unreachable. Notified: the declared first day. */
    startedAt: { type: Date, required: true },
    /** Offline signing: when DGII was reachable again. Notified: when the contingency ended. */
    endedAt: { type: Date },
    closedAt: { type: Date },
    /** Notified: why, and DGII's reference for the notification the Organization made. */
    reason: { type: String, maxlength: 250 },
    dgiiReference: { type: String, maxlength: 60 },
  },
  { timestamps: true },
);

contingencySchema.plugin(tenantScopedPlugin);
// At most one ongoing period of each kind per Organization: opening is safe under concurrency.
contingencySchema.index(
  { organizationId: 1, kind: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } },
);
contingencySchema.index({ organizationId: 1, createdAt: -1 });

export type ContingencyAttributes = InferSchemaType<typeof contingencySchema> & TenantOwned;

export const ContingencyPeriod = model<ContingencyAttributes>(
  'ContingencyPeriod',
  contingencySchema,
);
