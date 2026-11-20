import { z } from 'zod';

/** Machine-readable error codes; the user-facing text travels separately in `message`. */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  /** The password was right; the account also needs its authenticator's code. */
  'TOTP_REQUIRED',
  'FORBIDDEN',
  /** Nothing is paid for: the Organization subscribes or pays before it issues. */
  'PAYMENT_REQUIRED',
  /** Its transactions are all used: it buys more before it issues. */
  'QUOTA_EXCEEDED',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  /** DGII could not be reached, or refused what was sent: nothing is lost, it can be retried. */
  'DGII_ERROR',
  'INTERNAL_ERROR',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);

export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Per-field messages of a VALIDATION_ERROR, keyed by the field's path (`newPassword`). */
export const fieldErrorsSchema = z.record(z.string(), z.string());

export type FieldErrors = z.infer<typeof fieldErrorsSchema>;

/** The body of every non-2xx API response. */
export const apiErrorBodySchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    fields: fieldErrorsSchema.optional(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
