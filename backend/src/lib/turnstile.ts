import type { Logger } from './logger';

/** What a Turnstile widget was placed on: checked against what Cloudflare says it solved. */
export type TurnstileAction = 'signup' | 'contact' | 'password-reset';

export interface Turnstile {
  /** Whether a secret is configured. Without one (development, tests) every check passes. */
  readonly enabled: boolean;
  /**
   * Whether `token` is a fresh, unused proof from Cloudflare that a person solved the widget placed
   * for `action`. A missing token or a refusal is `false`. Cloudflare itself being unreachable or
   * failing is not the visitor's fault and must not stop the forms: that lets the request through
   * (logged), and the per-IP limits still apply.
   */
  verify(
    token: string | undefined,
    options: { action: TurnstileAction; ip?: string },
  ): Promise<boolean>;
}

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5_000;

interface SiteverifyResponse {
  success?: boolean;
  action?: string;
  'error-codes'?: string[];
}

export interface TurnstileDependencies {
  /** The widget's secret key (server side only). Absent: Turnstile is off. */
  secret: string | undefined;
  logger: Logger;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

export function createTurnstile({
  secret,
  logger,
  fetch: fetchImpl = globalThis.fetch,
}: TurnstileDependencies): Turnstile {
  if (!secret) return { enabled: false, verify: () => Promise.resolve(true) };

  return {
    enabled: true,
    async verify(token, { action, ip }) {
      if (!token) return false;
      try {
        const body = new URLSearchParams({ secret, response: token });
        if (ip) body.set('remoteip', ip);
        const response = await fetchImpl(SITEVERIFY_URL, {
          method: 'POST',
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) {
          logger.error(
            { status: response.status },
            'Turnstile is failing: letting the form through',
          );
          return true;
        }
        const result = (await response.json()) as SiteverifyResponse;
        if (!result.success) {
          logger.info({ codes: result['error-codes'], action }, 'Turnstile refused a token');
          return false;
        }
        // A token solved on one form must not open another.
        if (result.action && result.action !== action) {
          logger.warn({ expected: action, got: result.action }, 'Turnstile token for another form');
          return false;
        }
        return true;
      } catch (err) {
        logger.error({ err }, 'Turnstile is unreachable: letting the form through');
        return true;
      }
    },
  };
}
