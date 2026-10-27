import { APPROVAL_DECISIONS } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from '../documents/retention';

/**
 * A buyer's commercial approval or rejection (ACECF) of a document the Organization issued
 * (implementation plan 7.1; DGII's "Formato Aprobación Comercial"), received on its approval URL:
 * the signed XML exactly as received and what it decided. At most one per document. A fiscal
 * record of the transaction: a rejection obliges the issuer to cancel the document with a credit
 * note. Retained, immutable (retention.ts).
 */
const buyerApprovalSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, ref: 'EcfDocument', required: true },
    encf: { type: String, required: true, match: /^E\d{12}$/ },
    buyerRnc: { type: String, required: true, match: /^(\d{9}|\d{11})$/ },
    decision: { type: String, enum: APPROVAL_DECISIONS, required: true },
    /** `DetalleMotivoRechazo`, which a rejection carries. */
    reason: { type: String, maxlength: 250 },
    /** `FechaHoraAprobacionComercial`, as the buyer wrote it: `dd-MM-yyyy HH:mm:ss`, Dominican time. */
    decidedAt: { type: String, required: true },
    /** The signed ACECF, exactly as received. */
    xml: { type: String, required: true },
    receivedAt: { type: Date, required: true },
    retainUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

buyerApprovalSchema.plugin(tenantScopedPlugin);
buyerApprovalSchema.plugin(retainedPlugin, { mutablePaths: [] });
buyerApprovalSchema.index({ organizationId: 1, documentId: 1 }, { unique: true });

export type BuyerApprovalAttributes = InferSchemaType<typeof buyerApprovalSchema> & TenantOwned;

export const BuyerApproval = model<BuyerApprovalAttributes>('BuyerApproval', buyerApprovalSchema);
