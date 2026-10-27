import type { ErrorCode, FieldErrors } from '@billingsoft/shared';

/** An error whose status, code, message and field errors are safe to send to the client as-is. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: FieldErrors,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
