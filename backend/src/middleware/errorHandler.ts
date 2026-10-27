import type { ApiErrorBody } from '@billingsoft/shared';
import type { ErrorRequestHandler } from 'express';
import { AppError } from '../lib/errors';
import type { Logger } from '../lib/logger';

/**
 * Last middleware: turns any thrown error into the shared `{ error: { code, message, fields? } }`
 * body.
 * Only `AppError`s reach the client as written; anything else is logged and answered with a
 * generic 500, so internals (stack traces, driver messages) never leak.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = {
        error: { code: err.code, message: err.message, ...(err.fields && { fields: err.fields }) },
      };
      res.status(err.status).json(body);
      return;
    }

    logger.error({ err }, 'Unhandled error');
    const body: ApiErrorBody = {
      error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error inesperado.' },
    };
    res.status(500).json(body);
  };
}
