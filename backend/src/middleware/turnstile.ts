import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors';
import type { Turnstile, TurnstileAction } from '../lib/turnstile';

const NOT_VERIFIED = 'No pudimos comprobar que usted es una persona. Intente de nuevo.';

/**
 * Closes a public endpoint to scripts: the body's `turnstileToken` must be a fresh Cloudflare
 * Turnstile proof for `action`. Mount after body validation (and after the cheap per-IP limit, so a
 * flood is turned away before it costs a call to Cloudflare). The token is removed from the body so
 * it never reaches the handler.
 */
export function requireHuman(turnstile: Turnstile, action: TurnstileAction): RequestHandler {
  return async (req, _res, next) => {
    const body = req.body as { turnstileToken?: string };
    const token = body.turnstileToken;
    delete body.turnstileToken;

    if (!(await turnstile.verify(token, { action, ip: req.clientIp }))) {
      throw new AppError(400, 'VALIDATION_ERROR', NOT_VERIFIED, { turnstileToken: NOT_VERIFIED });
    }
    next();
  };
}
