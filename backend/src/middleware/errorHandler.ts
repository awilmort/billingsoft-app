import type { ApiErrorBody } from '@billingsoft/shared';
import type { ErrorRequestHandler } from 'express';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';

/** The JSON body parser refusing a body over its limit. */
const isBodyTooLarge = (err: unknown) =>
  typeof err === 'object' &&
  err !== null &&
  (err as { type?: unknown }).type === 'entity.too.large';

/**
 * Last middleware: turns any thrown error into the shared `{ error: { code, message, fields?,
 * details? } }` body.
 * Only `AppError`s reach the client as written; anything else is logged and answered with a
 * generic 500, so internals (stack traces, driver messages) never leak.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.fields && { fields: err.fields }),
          ...(err.details && { details: err.details }),
        },
      };
      res.status(err.status).json(body);
      return;
    }

    if (isBodyTooLarge(err)) {
      const body: ApiErrorBody = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Los datos enviados son demasiado grandes.',
        },
      };
      res.status(413).json(body);
      return;
    }

    logger.error({ err }, 'Unhandled error');
    const body: ApiErrorBody = {
      error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error inesperado.' },
    };
    res.status(500).json(body);
  };
}
