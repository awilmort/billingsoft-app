import { DGII_ENVIRONMENTS, SUBMISSION_ROUTES, SUBMISSION_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';
import { retainedPlugin } from '../documents/retention';
import { DGII_STATUSES } from '../dgii/dgiiClient';

const messageSchema = new Schema(
  { code: { type: String }, message: { type: String, required: true } },
  { _id: false },
);

/**
 * One answer of DGII's, kept whenever it says something new: `received` for the TrackId Recepción
 * gives, then each change of DGII's status (and its messages).
 */
const answerSchema = new Schema(
  {
    at: { type: Date, required: true },
    dgiiStatus: { type: String, enum: ['received', ...DGII_STATUSES], required: true },
    messages: { type: [messageSchema], default: [] },
    sequenceUsed: { type: Boolean },
  },
  { _id: false },
);

/**
 * One transmission of a stored document to DGII (implementation plan 3.2) and what DGII made of it,
 * answer by answer (4.3): part of the document's record, retained like it and never deleted. A
 * document can be submitted more than once; DGII gives each submission its own TrackId.
 */
const dgiiSubmissionSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, ref: 'EcfDocument', required: true },
    /** The DGII environment it was sent to: it is only ever polled there. */
    environment: { type: String, enum: DGII_ENVIRONMENTS, required: true },
    encf: { type: String, required: true, match: /^E\d{12}$/ },
    route: { type: String, enum: SUBMISSION_ROUTES, required: true },
    /** DGII's receipt for an `ecf` submission. */
    trackId: { type: String },
    status: { type: String, enum: SUBMISSION_STATUSES, required: true },
    /** DGII's validation messages, as of its latest answer. */
    messages: { type: [messageSchema], default: [] },
    /**
     * DGII's `secuenciaUtilizada`: false only for a rejection that leaves the e-NCF free to reuse.
     * Absent until DGII says.
     */
    sequenceUsed: { type: Boolean },
    /** When DGII says it received the document, as DGII wrote it. */
    dgiiReceivedAt: { type: String },
    /** How many times DGII has been asked for the verdict. */
    polls: { type: Number, required: true, default: 0 },
    /** When to ask DGII next, while `in_process`. */
    nextPollAt: { type: Date },
    /** When it reached a final status. */
    resolvedAt: { type: Date },
    /** When it was sent: polling gives up 24 hours later. */
    submittedAt: { type: Date, required: true },
    /** Who or what submitted it: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
    submittedBy: { type: String, required: true, maxlength: 100 },
    /** Every answer that changed something, oldest first. */
    history: { type: [answerSchema], default: [] },
  },
  { timestamps: true },
);

dgiiSubmissionSchema.plugin(tenantScopedPlugin);
dgiiSubmissionSchema.plugin(retainedPlugin, {
  mutablePaths: [
    'status',
    'messages',
    'sequenceUsed',
    'dgiiReceivedAt',
    'polls',
    'nextPollAt',
    'resolvedAt',
    'history',
  ],
});
dgiiSubmissionSchema.index(
  { organizationId: 1, trackId: 1 },
  { unique: true, partialFilterExpression: { trackId: { $type: 'string' } } },
);
dgiiSubmissionSchema.index({ organizationId: 1, documentId: 1 });
// The polling job's query: in-process submissions of one environment whose next poll is due.
dgiiSubmissionSchema.index({ status: 1, environment: 1, nextPollAt: 1 });

export type DgiiSubmissionAttributes = InferSchemaType<typeof dgiiSubmissionSchema> & TenantOwned;

export const DgiiSubmission = model<DgiiSubmissionAttributes>(
  'DgiiSubmission',
  dgiiSubmissionSchema,
);
