import type { ErrorCode, ErrorDetails, FieldErrors } from '@billingsoft/shared';

/**
 * An error whose status, code, message, field errors and details are safe to send to the client
 * as-is.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: FieldErrors,
    readonly details?: ErrorDetails,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
