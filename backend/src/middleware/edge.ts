import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors';

/** Added by the frontend's proxy.ts to every `/api/*` request it forwards. */
export const EDGE_SECRET_HEADER = 'x-billingsoft-edge-secret';
/** The browser's IP as the frontend saw it (Vercel's X-Forwarded-For). */
export const CLIENT_IP_HEADER = 'x-billingsoft-client-ip';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express' documented augmentation point
  namespace Express {
    interface Request {
      /** The client's IP for rate limiting, set by `requireEdgeSecret`. */
      clientIp?: string;
    }
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Admits only requests forwarded by the frontend (BILLINGSOFT_ARCHITECTURE.md §5.2): the browser API
 * is not callable directly, so its CSRF and rate-limit assumptions always hold. Compared in
 * constant time (over fixed-length digests, so length does not leak either).
 *
 * Only behind this check is the forwarded client IP trusted: anyone could send the header, but only
 * the frontend also knows the secret. Without a forwarded IP, the socket's (Express `req.ip`) is used.
 */
export function requireEdgeSecret(secret: string): RequestHandler {
  const expected = digest(secret);
  return (req, _res, next) => {
    const presented = req.get(EDGE_SECRET_HEADER);
    if (presented === undefined || !timingSafeEqual(digest(presented), expected)) {
      throw new AppError(403, 'FORBIDDEN', 'Solicitud no permitida.');
    }
    const forwardedIp = req.get(CLIENT_IP_HEADER)?.trim();
    req.clientIp = forwardedIp && isIP(forwardedIp) ? forwardedIp : (req.ip ?? 'unknown');
    next();
  };
}
