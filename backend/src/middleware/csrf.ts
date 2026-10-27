import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Sent by the frontend's API client; a cross-site form or image cannot set it. */
export const REQUESTED_WITH_HEADER = 'X-Requested-With';
export const REQUESTED_WITH_VALUE = 'XMLHttpRequest';

/**
 * CSRF guard for state-changing requests (BILLINGSOFT_ARCHITECTURE.md §5.2), on top of the
 * SameSite=Lax session cookie: `Origin` must be this surface's own origin (browsers always send it
 * on these requests) and `X-Requested-With` must be present, which forces a CORS preflight that this
 * API never grants.
 */
export function csrfGuard(allowedOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (
      !SAFE_METHODS.has(req.method) &&
      (req.get('Origin') !== allowedOrigin ||
        req.get(REQUESTED_WITH_HEADER) !== REQUESTED_WITH_VALUE)
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Solicitud no permitida.');
    }
    next();
  };
}
