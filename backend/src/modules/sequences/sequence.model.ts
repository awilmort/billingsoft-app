import {
  DGII_ENVIRONMENTS,
  ECF_TYPE_RULES,
  ECF_TYPES,
  MAX_SEQUENCE_NUMBER,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/** The Dominican Republic's UTC offset: no daylight saving time. */
const DOMINICAN_OFFSET = '-04:00';

/**
 * When a range valid through `expiresOn` (a calendar date) stops being usable: the end of that day
 * in the Dominican Republic.
 */
export function expiryInstant(expiresOn: string): Date {
  const startOfDay = new Date(`${expiresOn}T00:00:00${DOMINICAN_OFFSET}`);
  return new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
}

const annulledRangeSchema = new Schema(
  {
    from: { type: Number, required: true },
    to: { type: Number, required: true },
  },
  { _id: false },
);

/**
 * A range of e-NCF numbers DGII authorized one Organization for one document type in one DGII
 * environment (BILLINGSOFT_ARCHITECTURE.md §3.5, §3.6, §4.2): what `testecf` authorizes means
 * nothing in `certecf` or production, and numbers used in one are free in another. `next` is the number the next allocation hands out;
 * once it passes `rangeEnd` the range is exhausted. Valid through `expiresOn` (Dec 31 of the year
 * after authorization), except for the types whose ranges do not expire (32 and 34: their e-CF has
 * no `FechaVencimientoSecuencia`, and DGII's pre-certification ranges for them have no expiry
 * either; shared/src/ecfTypes.ts). Recorded by sequences.service.ts,
 * allocated by sequence.allocator.ts, cancelled (in part) by annulment.service.ts.
 */
const sequenceSchema = new Schema(
  {
    documentType: { type: String, enum: ECF_TYPES, required: true },
    /** The DGII environment it was authorized in: the Organization's, when it was recorded. */
    environment: { type: String, enum: DGII_ENVIRONMENTS, required: true, default: 'testecf' },
    rangeStart: { type: Number, required: true, min: 1, max: MAX_SEQUENCE_NUMBER },
    rangeEnd: { type: Number, required: true, min: 1, max: MAX_SEQUENCE_NUMBER },
    next: { type: Number, required: true },
    /** The last day it is valid, `YYYY-MM-DD`, as DGII authorized it (`FechaVencimientoSecuencia`). */
    expiresOn: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    /** Derived from `expiresOn`: the instant allocation stops. */
    expiresAt: { type: Date },
    status: { type: String, enum: ['active', 'cancelled'], required: true, default: 'active' },
    /**
     * Numbers cancelled at DGII (ANECF) before they were allocated: allocation skips them. Numbers
     * cancelled after allocation (documents signed but never sent) are marked on their documents.
     */
    annulled: { type: [annulledRangeSchema], default: [] },
    /**
     * The notices about its type already given while it was the type's newest range, so each is given
     * once and a new range starts afresh (sequenceNotices.ts).
     */
    noticesGiven: { type: [String], default: [] },
  },
  { timestamps: true },
);

sequenceSchema.plugin(tenantScopedPlugin);
sequenceSchema.index({ organizationId: 1, environment: 1, documentType: 1, status: 1 });

sequenceSchema.pre('validate', function () {
  if (this.rangeStart > this.rangeEnd) {
    this.invalidate('rangeEnd', 'rangeEnd must not be below rangeStart');
  }
  if (this.next < this.rangeStart || this.next > this.rangeEnd + 1) {
    this.invalidate('next', 'next must lie within the range, or just past its end');
  }
  const expires = ECF_TYPE_RULES[this.documentType].sequenceExpires;
  if (expires && !this.expiresOn) {
    this.invalidate('expiresOn', `a type ${this.documentType} range must have an expiry date`);
  } else if (!expires && this.expiresOn) {
    this.invalidate('expiresOn', `a type ${this.documentType} range does not expire`);
  }
  if (this.expiresOn) this.expiresAt = expiryInstant(this.expiresOn);
});

export type SequenceAttributes = InferSchemaType<typeof sequenceSchema> & TenantOwned;

export const Sequence = model<SequenceAttributes>('Sequence', sequenceSchema);
