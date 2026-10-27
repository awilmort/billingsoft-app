import { z } from 'zod';
import { certificateStateSchema } from './certificates';
import { contingencySchema } from './contingency';
import { dgiiEnvironmentSchema, ecfTypeSchema } from './dgii';
import { documentSummarySchema } from './documents';

/**
 * Contract of the dashboard's home, `GET /api/dashboard` (implementation plan 8.2): a summary of
 * the active Organization. Each section is present only when the user's role may see what it
 * summarizes (documents, sequences, certificate, received documents).
 */

/** How many documents each "needs attention" list shows. */
export const ATTENTION_LIST_SIZE = 5;

/** Where the numbers of a type stand: usable, running low, or none to issue with. */
export const SEQUENCE_HEALTHS = ['ok', 'low', 'none'] as const;
export const sequenceHealthSchema = z.enum(SEQUENCE_HEALTHS);
export type SequenceHealth = z.infer<typeof sequenceHealthSchema>;

export const dashboardSchema = z.object({
  dgii: z.object({ environment: dgiiEnvironmentSchema }),
  documents: z
    .object({
      recent: z.array(documentSummarySchema),
      /** Signed and not sent, with DGII validating, or without its answer in time. */
      awaitingDgii: z.number(),
      rejected: z.number(),
      /** Those awaiting DGII or rejected, newest first. */
      attention: z.array(documentSummarySchema),
    })
    .optional(),
  /** Per type that has any range recorded. */
  sequences: z
    .array(
      z.object({
        documentType: ecfTypeSchema,
        /** Numbers left across the ranges that can number documents now. */
        remaining: z.number(),
        health: sequenceHealthSchema,
        /** The soonest expiry among those ranges, `YYYY-MM-DD`; none if they do not expire. */
        expiresOn: z.string().optional(),
      }),
    )
    .optional(),
  certificate: z
    .object({
      /** `none`: no certificate is uploaded. */
      state: certificateStateSchema.or(z.literal('none')),
      validTo: z.iso.datetime().optional(),
    })
    .optional(),
  /** Contingencies not yet closed, with the clock each runs against. */
  contingencies: z.array(contingencySchema).optional(),
  /** Received documents still awaiting the Organization's decision. */
  approvals: z.object({ awaiting: z.number() }).optional(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
