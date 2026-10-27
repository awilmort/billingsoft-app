import { z } from 'zod';
import { ecfTypeSchema } from './dgii';

/**
 * Contracts of the Organization's e-NCF ranges, `/api/sequences` (BILLINGSOFT_ARCHITECTURE.md
 * §3.6): the ranges DGII authorized it, which every issued document takes its number from.
 */

/** The largest number an e-NCF's 10-digit sequence part can hold. */
export const MAX_SEQUENCE_NUMBER = 9_999_999_999;

const sequenceNumberSchema = z.coerce
  .number('Ingrese un número.')
  .int('Ingrese un número entero.')
  .min(1, 'El número debe ser 1 o mayor.')
  .max(MAX_SEQUENCE_NUMBER, 'Una secuencia tiene como máximo 10 dígitos.');

/**
 * `POST /api/sequences` — a range DGII authorized. Its last valid day is required for the types
 * whose ranges expire, and refused for the others (32 and 34).
 */
export const recordSequenceRequestSchema = z
  .object({
    documentType: ecfTypeSchema,
    rangeStart: sequenceNumberSchema,
    rangeEnd: sequenceNumberSchema,
    expiresOn: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.iso.date('Ingrese una fecha válida.').optional(),
    ),
  })
  .refine((range) => range.rangeEnd >= range.rangeStart, {
    path: ['rangeEnd'],
    message: 'El final del rango no puede ser menor que su inicio.',
  });
export type RecordSequenceRequest = z.input<typeof recordSequenceRequestSchema>;

export const sequenceSchema = z.object({
  id: z.string(),
  documentType: ecfTypeSchema,
  rangeStart: z.number(),
  rangeEnd: z.number(),
  /** The number the next document takes; past `rangeEnd` once used up. */
  next: z.number(),
  /** Its last valid day, `YYYY-MM-DD`; absent on types whose ranges do not expire. */
  expiresOn: z.string().optional(),
  /** Numbers it has left: neither used nor cancelled at DGII. */
  remaining: z.number(),
  /** Whether it can number documents now: not used up, not expired, not cancelled. */
  usable: z.boolean(),
});
export type Sequence = z.infer<typeof sequenceSchema>;

/** `GET /api/sequences` — by type, then by range. */
export const sequenceListResponseSchema = z.object({ sequences: z.array(sequenceSchema) });
export type SequenceListResponse = z.infer<typeof sequenceListResponseSchema>;

/** `POST /api/sequences` (201). */
export const sequenceResponseSchema = z.object({ sequence: sequenceSchema });
export type SequenceResponse = z.infer<typeof sequenceResponseSchema>;
