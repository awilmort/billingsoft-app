import {
  AUTOMATION_ACTIVITIES,
  AUTOMATION_HINTS,
  AUTOMATION_PHASES,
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
    /**
     * Where the automated mode stands (shared/src/certification.ts `AUTOMATION_PHASES`; the
     * `needs_password` phase is not stored, it is the lack of `portalPassword`), what it is doing,
     * and what the background job needs to continue it (certificationAutomation.ts).
     */
    automation: {
      type: new Schema(
        {
          phase: {
            type: String,
            enum: AUTOMATION_PHASES.filter((phase) => phase !== 'needs_password'),
            required: true,
            default: 'idle',
          },
          activity: { type: String, enum: AUTOMATION_ACTIVITIES },
          portalStep: { type: Number },
          /** DGII's or the portal's words for the error it stopped on, and what to do about it. */
          message: { type: String },
          hint: { type: String, enum: AUTOMATION_HINTS },
          /** When the background job takes it up next (`running` and `waiting` only). */
          nextRunAt: { type: Date },
          /** Claimed by a job run until then, so two runs never work on it at once. */
          lockedUntil: { type: Date },
          /** The portal could not be reached this many times in a row. */
          failures: { type: Number, required: true, default: 0 },
          /** Who started it: the signatures it makes are recorded under them. */
          requestedBy: { type: String },
          /** When the signed application was uploaded. */
          applicationSubmittedAt: { type: Date },
          /** When the printed representations of the simulation (step 5) were uploaded. */
          printedSubmittedAt: { type: Date },
          /** When the signed sworn declaration (step 13) was uploaded. */
          declarationSubmittedAt: { type: Date },
          /**
           * The messages the portal had logged for the step when BillingSoft sent what the step asks
           * (the application, the printed representations, the consumer invoices, the sworn
           * declaration): a message logged after that is DGII's answer.
           */
          logsBefore: { type: [String], default: undefined },
          /**
           * The portal step (7 to 12) at which BillingSoft confirmed the URLs or started DGII's
           * test, so it is not done twice while DGII answers.
           */
          actedStep: { type: Number },
          /** Times the application was generated since the step started, or was last retried. */
          applicationAttempts: { type: Number },
          updatedAt: { type: Date },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({}),
    },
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
    /**
     * The simulation's consumer invoices (under DOP 250,000) the automated certification already
     * uploaded to DGII's portal: it asks for each once, after DGII accepted their summaries.
     */
    uploadedSimulationInvoices: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true },
);

certificationSchema.plugin(tenantScopedPlugin);
certificationSchema.index({ 'automation.phase': 1, 'automation.nextRunAt': 1 });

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
