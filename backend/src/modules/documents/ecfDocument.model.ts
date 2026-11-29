import { DGII_ENVIRONMENTS, DOCUMENT_STATUSES, ECF_TYPES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from './retention';

/**
 * An issued fiscal document (implementation plan 4.3; BILLINGSOFT_ARCHITECTURE.md §4.3): the signed
 * XML exactly as issued, and what to find it by. Immutable but for its status (retention.ts), kept at
 * least 10 years (`retainUntil`), never deleted. Its DGII history is its submissions
 * (DgiiSubmission, by `documentId`); its printed representation is rendered from the XML (Phase 6).
 *
 * Stored in MongoDB, not object storage: the e-NCF must be allocated in the same transaction that
 * stores the document (plan 0.3), which only the database can join. Architecture §4.3 records why.
 */
const documentSchema = new Schema(
  {
    documentType: { type: String, enum: ECF_TYPES, required: true },
    /**
     * The DGII environment it was issued for (the Organization's, then): where it is sent and
     * checked, and what its printed QR points to. Fixed with the document, whatever the Organization
     * is later moved to.
     */
    environment: { type: String, enum: DGII_ENVIRONMENTS, required: true, default: 'testecf' },
    encf: { type: String, required: true, match: /^E\d{12}$/ },
    /** The authorized range the e-NCF was allocated from. */
    sequenceId: { type: Schema.Types.ObjectId, ref: 'Sequence', required: true },
    /** `FechaEmision`, `YYYY-MM-DD`. */
    issuedOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    buyerRnc: { type: String },
    /** A foreign buyer's identification (`IdentificadorExtranjero`), instead of an RNC. */
    buyerForeignId: { type: String },
    /** Absent on documents without a named buyer (a type 43 has none). */
    buyerName: { type: String },
    /**
     * The customer it was issued to, from the dashboard; a note, its document's. The buyer's details
     * are the document's own (above and in the XML), never read back from the customer.
     */
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    /** The NCF of the document it modifies or replaces (`NCFModificado`), e.g. a note's. */
    referencedNcf: { type: String },
    /**
     * Issued to production while the Organization (or its partner) was on its free trial. Set once,
     * when it is issued, and only ever `true`: such a document counts toward the trial's own limits
     * and never against the transactions of a paid plan, or as an extra one.
     */
    trial: { type: Boolean },
    /** The integrator's own identifier for it (a POS ticket number), sent through the API. */
    externalRef: { type: String, trim: true, maxlength: 100 },
    /** `MontoTotal`, DOP. */
    total: { type: Schema.Types.Decimal128, required: true },
    /** The first six characters of the signature: status lookups and the printed QR need it. */
    securityCode: { type: String, required: true, minlength: 6, maxlength: 6 },
    /** DGII's file name: issuer RNC + e-NCF. */
    fileName: { type: String, required: true },
    /** The signed e-CF, exactly as issued: what is sent, kept and printed. */
    xml: { type: String, required: true },
    /** For a type 32 under DOP 250,000: its signed summary (RFCE), which is what DGII receives. */
    summaryXml: { type: String },
    /** The offline-signing contingency it was issued in (plan 9.1); set when DGII was unreachable. */
    contingencyId: { type: Schema.Types.ObjectId, ref: 'ContingencyPeriod' },
    status: { type: String, enum: DOCUMENT_STATUSES, required: true, default: 'signed' },
    statusChangedAt: { type: Date, required: true },
    /** Kept at least until then (retention.ts). */
    retainUntil: { type: Date, required: true },
    /** Who or what issued it: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
    issuedBy: { type: String, required: true, maxlength: 100 },
  },
  { timestamps: true },
);

documentSchema.plugin(tenantScopedPlugin);
documentSchema.plugin(retainedPlugin, {
  mutablePaths: ['status', 'statusChangedAt', 'contingencyId'],
});
// One document per e-NCF: the database's own guard against numbering twice.
documentSchema.index({ organizationId: 1, encf: 1 }, { unique: true });
documentSchema.index({ organizationId: 1, createdAt: -1 });
// The documents of a month: what a plan's transactions are counted from.
documentSchema.index({ organizationId: 1, issuedOn: 1 });
documentSchema.index({ organizationId: 1, status: 1 });
// The documents of a contingency still to send.
documentSchema.index(
  { organizationId: 1, contingencyId: 1, status: 1 },
  { partialFilterExpression: { contingencyId: { $exists: true } } },
);
// A document found by the integrator's own identifier (`GET /v1/documents?externalRef=`).
documentSchema.index(
  { organizationId: 1, externalRef: 1 },
  { partialFilterExpression: { externalRef: { $exists: true } } },
);
// A customer's documents, newest first (the list's filter).
documentSchema.index(
  { organizationId: 1, customerId: 1, createdAt: -1 },
  { partialFilterExpression: { customerId: { $exists: true } } },
);
// The notes on a document (references.ts).
documentSchema.index(
  { organizationId: 1, referencedNcf: 1 },
  { partialFilterExpression: { referencedNcf: { $type: 'string' } } },
);

export type EcfDocumentAttributes = InferSchemaType<typeof documentSchema> & TenantOwned;

export const EcfDocument = model<EcfDocumentAttributes>('EcfDocument', documentSchema);
