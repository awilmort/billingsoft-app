import type { FieldErrors } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import type { z } from 'zod';
import { AppError } from '../lib/errors';

/** 400 VALIDATION_ERROR with the first message of each invalid field, keyed by its path. */
function validationError(error: z.ZodError): AppError {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    fields[issue.path.join('.') || '_'] ??= issue.message;
  }
  return new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', fields);
}

/**
 * Replaces `req.body` with its parsed (trimmed, normalized) value, or answers 400 VALIDATION_ERROR
 * with one message per invalid field. Handlers can then trust `req.body`'s shape.
 */
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) throw validationError(result.error);
    req.body = result.data;
    next();
  };
}

/**
 * A request's query string parsed with `schema`, or 400 VALIDATION_ERROR naming each invalid
 * parameter (Express 5's `req.query` cannot be replaced, so it is read, not rewritten).
 */
export function parseQuery<T extends z.ZodType>(schema: T, query: unknown): z.output<T> {
  const result = schema.safeParse(query);
  if (!result.success) throw validationError(result.error);
  return result.data;
}
