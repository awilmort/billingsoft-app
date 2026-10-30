import {
  CERTIFICATION_MODES,
  CERTIFICATION_SETS,
  CERTIFICATION_STAGES,
  CONFIRMATION_KEYS,
  ECF_TYPES,
  SET_DOCUMENT_KINDS,
  SET_DOCUMENT_STATUSES,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * An Organization's e-CF issuer certification (the wizard, BILLINGSOFT_ARCHITECTURE.md §3.5): that
 * it started, and what it confirmed it did in DGII's portal. At most one per Organization. What
 * BillingSoft did for it lives in its other records (documents, sequences, test sets), so this holds
 * only what nothing else can show. Its `_id` is the Organization's, which is what makes it one.
 */
const certificationSchema = new Schema(
  {
    startedAt: { type: Date, required: true },
    /** How the Organization completes the process; a certification that predates the choice is guided. */
    mode: { type: String, enum: CERTIFICATION_MODES, required: true, default: 'guided' },
    /**
     * The password of the Organization's account in DGII's certification portal, sealed
     * (lib/secretBox.ts), for the automated mode. Never read except to sign in to the portal.
     */
    portalPassword: { type: String, select: false },
    /** When the automation last uploaded the signed application, so it is not uploaded again at once. */
    applicationSubmittedAt: { type: Date },
    confirmations: {
      type: [
        new Schema(
          {
            key: { type: String, enum: CONFIRMATION_KEYS, required: true },
            confirmedAt: { type: Date, required: true },
            confirmedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    /**
     * Stages the Organization said it completed: what only it can know when it did them in DGII's
     * portal, or before using the wizard. Such a stage is done whatever BillingSoft can see of it.
     */
    completedStages: {
      type: [
        new Schema(
          {
            stage: { type: String, enum: CERTIFICATION_STAGES, required: true },
            completedAt: { type: Date, required: true },
            completedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    /**
     * The simulation's rejected documents the Organization asked to retry: a kind whose latest
     * document DGII rejected is issued again only once that document is among them.
     */
    retriedRejections: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true },
);

certificationSchema.plugin(tenantScopedPlugin);

export type CertificationAttributes = InferSchemaType<typeof certificationSchema> & TenantOwned;
export const Certification = model<CertificationAttributes>('Certification', certificationSchema);

/**
 * One document of a DGII test data set, built from the set and signed with the Organization's
 * certificate, and where DGII has it. These are not fiscal documents (nothing here has fiscal
 * effect, and DGII asks for a new set when one is rejected), so they are kept apart from the issued
 * ones and replaced with the set.
 */
const setDocumentSchema = new Schema(
  {
    set: { type: String, enum: CERTIFICATION_SETS, required: true },
    /** The e-NCF; an approval's, the e-CF it decides on. */
    key: { type: String, required: true },
    kind: { type: String, enum: SET_DOCUMENT_KINDS, required: true },
    /** The e-CF type; `32` for the summary of a consumer invoice too. */
    type: { type: String, enum: ECF_TYPES, required: true },
    fileName: { type: String, required: true },
    /** The signed document, exactly as sent. */
    xml: { type: String, required: true },
    status: { type: String, enum: SET_DOCUMENT_STATUSES, required: true, default: 'ready' },
    /** DGII's TrackId, for an e-CF (a summary and an approval are answered at once). */
    trackId: { type: String },
    messages: { type: [String], default: [] },
  },
  { timestamps: true },
);

setDocumentSchema.plugin(tenantScopedPlugin);
setDocumentSchema.index({ organizationId: 1, set: 1, key: 1, kind: 1 }, { unique: true });

export type SetDocumentAttributes = InferSchemaType<typeof setDocumentSchema> & TenantOwned;
export const SetDocument = model<SetDocumentAttributes>(
  'CertificationSetDocument',
  setDocumentSchema,
);
