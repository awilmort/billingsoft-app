import { canonicalEmail, type ApiErrorBody } from '@billingsoft/shared';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';

const rateLimitedHandler: Options['handler'] = (_req, res) => {
  const body: ApiErrorBody = {
    error: {
      code: 'RATE_LIMITED',
      message: 'Demasiadas solicitudes. Espere un momento e intente nuevamente.',
    },
  };
  res.status(429).json(body);
};

/** The client IP `requireEdgeSecret` resolved, with IPv6 addresses grouped by /56 subnet. */
function clientKey(req: Request): string {
  return ipKeyGenerator(req.clientIp ?? req.ip ?? 'unknown');
}

/**
 * In-memory counters: the API runs as a single instance (BILLINGSOFT_ARCHITECTURE.md §8). Moving to
 * several instances means moving these to a shared store.
 */
function limiter(options: Partial<Options>): RequestHandler {
  return rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: rateLimitedHandler,
    // Keys come from requireEdgeSecret's client IP, not from X-Forwarded-For.
    validate: { xForwardedForHeader: false },
    ...options,
  });
}

const MINUTE = 60_000;

/** Every browser API request, per client IP. */
export function globalRateLimit(): RequestHandler {
  return limiter({ windowMs: 15 * MINUTE, limit: 300, keyGenerator: clientKey });
}

/**
 * Failed logins per client IP + email, over 15 minutes — on top of the per-account lockout, it slows
 * one source guessing passwords. Runs after body validation, so `email` is normalized.
 */
export function loginRateLimit(): RequestHandler {
  return limiter({
    windowMs: 15 * MINUTE,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${clientKey(req)}|${(req.body as { email: string }).email}`,
  });
}

/** Password-reset emails per client IP + email per hour, so nobody can flood an inbox. */
export function passwordResetRateLimit(): RequestHandler {
  return limiter({
    windowMs: 60 * MINUTE,
    limit: 5,
    keyGenerator: (req) => `${clientKey(req)}|${(req.body as { email: string }).email}`,
  });
}

/**
 * Password-reset emails per address per hour, whatever the client IP: the per-IP limit above stops
 * one source, this one stops many sources flooding one person's inbox.
 */
export function passwordResetAddressRateLimit(): RequestHandler {
  return limiter({
    windowMs: 60 * MINUTE,
    limit: 5,
    keyGenerator: (req) => `address|${(req.body as { email: string }).email}`,
  });
}

/** Requests per signed-in user per hour, for actions that send email (verification links). */
export function perUserHourlyRateLimit(limit: number): RequestHandler {
  return limiter({
    windowMs: 60 * MINUTE,
    limit,
    keyGenerator: (req) => String(req.user?.userId ?? clientKey(req)),
  });
}

/**
 * Wrong current passwords per signed-in account (user or operator), over 15 minutes, for actions
 * that re-check it (changing the password, turning off two-step verification), so a stolen session
 * cannot be used to guess it.
 */
export function currentPasswordRateLimit(): RequestHandler {
  return limiter({
    windowMs: 15 * MINUTE,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) =>
      String(req.user?.userId ?? req.operator?.platformUserId ?? clientKey(req)),
  });
}

/** Contact-form submissions per client IP per hour: enough for a person, not for a flood. */
export function contactRateLimit(): RequestHandler {
  return limiter({ windowMs: 60 * MINUTE, limit: 5, keyGenerator: clientKey });
}

/** Free-trial sign-ups per client IP per hour: each creates an Organization and sends an e-mail. */
export function signupRateLimit(): RequestHandler {
  return limiter({ windowMs: 60 * MINUTE, limit: 5, keyGenerator: clientKey });
}

/** Sign-up attempts per mailbox (every alias of it counts as one) per hour, whatever the IP. */
export function signupMailboxRateLimit(): RequestHandler {
  return limiter({
    windowMs: 60 * MINUTE,
    limit: 5,
    keyGenerator: (req) =>
      `mailbox|${canonicalEmail((req.body as { admin: { email: string } }).admin.email)}`,
  });
}

/**
 * Sign-ups across every client per hour: a ceiling a botnet rotating IPs and mailboxes cannot go
 * past, however many it has. Generous for real demand; raise it when demand outgrows it.
 */
export const SIGNUPS_PER_HOUR = 60;
export function signupCeilingRateLimit(limit = SIGNUPS_PER_HOUR): RequestHandler {
  return limiter({ windowMs: 60 * MINUTE, limit, keyGenerator: () => 'all' });
}

/** Invitations a signed-in user may send per hour: each emails a stranger from BillingSoft's domain. */
export const INVITATIONS_PER_HOUR = 20;

/**
 * Requests per client IP over 15 minutes on the peer endpoints (`/fe/*`), which other taxpayers'
 * systems call directly rather than through the frontend: generous, since an issuer's system may
 * send a day's invoices in a burst, but bounded.
 */
export function peerRateLimit(): RequestHandler {
  return limiter({
    windowMs: 15 * MINUTE,
    limit: 1200,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  });
}

/** Failed API-key attempts one IP may make in `failedApiKeyRateLimit`'s 15 minutes. */
export const FAILED_API_KEY_ATTEMPTS_PER_WINDOW = 20;

/**
 * Missing or invalid API keys per client IP over 15 minutes on `/v1`. The per-key limit below runs
 * after authentication, so it cannot see a source guessing keys; this one counts only the 401s
 * authentication answers and, once an IP has used them up, answers 429 to everything from it until
 * the window ends (a valid key from a shared IP included). Mount before `tenantFromApiKey`. The IP
 * is the connection's, resolved by Express from `TRUST_PROXY`: `/v1` is called directly, not
 * through the frontend's edge.
 */
export function failedApiKeyRateLimit(limit = FAILED_API_KEY_ATTEMPTS_PER_WINDOW): RequestHandler {
  return limiter({
    windowMs: 15 * MINUTE,
    limit,
    // A request that authenticated, or was refused for another reason, is not a failed guess.
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  });
}

/** Requests per API key per minute (BILLINGSOFT_ARCHITECTURE.md §6.2): per key, never per IP. */
export const API_KEY_REQUESTS_PER_MINUTE = 300;

/**
 * Per key and per Organization it acts for: a partner's key serves all its customers, and one busy
 * customer must not exhaust the others' allowance. Mount after `tenantFromApiKey`.
 */
export function apiKeyRateLimit(limit = API_KEY_REQUESTS_PER_MINUTE): RequestHandler {
  return limiter({
    windowMs: MINUTE,
    limit,
    keyGenerator: (req) =>
      `${String(req.apiClient!._id)}:${String(req.actingFor ?? req.apiClient!.organizationId)}`,
  });
}
