import { APPROVAL_DECISIONS, DGII_ENVIRONMENTS, ECF_TYPES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from '../documents/retention';

/**
 * An e-CF another issuer sent the Organization as its buyer (implementation plan 7.1;
 * BILLINGSOFT_ARCHITECTURE.md §3.4's peer receiver): the signed XML exactly as received, what to
 * find it by, and the acknowledgment (ARECF) the Organization answered. Only documents it
 * acknowledged as received are stored. A fiscal record of the buyer's purchases (its costs and ITBIS
 * credit rest on it): kept at least 10 years, never deleted, immutable (retention.ts) but for the
 * Organization's commercial approval, which is set once (plan 7.2).
 */
const approvalSchema = new Schema(
  {
    decision: { type: String, enum: APPROVAL_DECISIONS, required: true },
    /** Why it was rejected: a rejection has one, an approval none. */
    reason: { type: String, maxlength: 250 },
    decidedAt: { type: Date, required: true },
    /** The user who decided it in the dashboard… */
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    /** …or the API key that did, through the public API: exactly one of the two. */
    apiClientId: { type: Schema.Types.ObjectId, ref: 'ApiClient' },
    /** The signed ACECF, exactly as sent to DGII and the issuer. */
    xml: { type: String, required: true },
  },
  { _id: false },
);

const receivedDocumentSchema = new Schema(
  {
    documentType: { type: String, enum: ECF_TYPES, required: true },
    encf: { type: String, required: true, match: /^E\d{12}$/ },
    issuerRnc: { type: String, required: true, match: /^(\d{9}|\d{11})$/ },
    /** `RazonSocialEmisor`. */
    issuerName: { type: String, required: true },
    /** `FechaEmision`, `YYYY-MM-DD`. */
    issuedOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    /** `MontoTotal`, DOP. */
    total: { type: Schema.Types.Decimal128, required: true },
    /** `TotalITBIS`, when the document states one. */
    itbisTotal: { type: Schema.Types.Decimal128 },
    /** The NCF it modifies (`NCFModificado`), e.g. a note's. */
    referencedNcf: { type: String },
    /** The first six characters of its signature, as its printed QR and DGII's lookups use it. */
    securityCode: { type: String, required: true, minlength: 6, maxlength: 6 },
    /** DGII's file name: issuer RNC + e-NCF. */
    fileName: { type: String, required: true },
    /** The signed e-CF, exactly as received. */
    xml: { type: String, required: true },
    /** The signed ARECF answered for it, exactly as sent. */
    acknowledgmentXml: { type: String, required: true },
    receivedAt: { type: Date, required: true },
    /**
     * The DGII environment the Organization was in when it received it, so that once it is in
     * production the documents it received while being certified are out of its sight
     * (`environmentScope.ts`). Absent on those received before it was kept.
     */
    environment: { type: String, enum: DGII_ENVIRONMENTS },
    /** The Organization's decision on it: absent until it decides, then never changed. */
    approval: { type: approvalSchema },
    /** Kept at least until then (retention.ts). */
    retainUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

receivedDocumentSchema.plugin(tenantScopedPlugin);
receivedDocumentSchema.plugin(retainedPlugin, { mutablePaths: ['approval'] });
// One per issuer and e-NCF: a second sending of the same document is a duplicate (ARECF code 3).
receivedDocumentSchema.index({ organizationId: 1, issuerRnc: 1, encf: 1 }, { unique: true });
receivedDocumentSchema.index({ organizationId: 1, receivedAt: -1 });

export type ReceivedDocumentAttributes = InferSchemaType<typeof receivedDocumentSchema> &
  TenantOwned;

export const ReceivedDocument = model<ReceivedDocumentAttributes>(
  'ReceivedDocument',
  receivedDocumentSchema,
);
