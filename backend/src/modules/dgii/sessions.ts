import type { DgiiEnvironment } from '@billingsoft/shared';
import type { CertificateCustody } from '../certificates/certificateCustody';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { requestToken } from './authentication';

/**
 * DGII session manager (implementation plan 3.1; BILLINGSOFT_ARCHITECTURE.md §3.4, §4.2): one DGII
 * token per Organization, obtained with that Organization's own certificate and reused until shortly
 * before it expires. Why no token can cross Organizations: DGII_SESSIONS.md.
 */

/** A token is replaced this long before it expires, so none lapses during a request. */
export const REFRESH_MARGIN_MS = 5 * 60_000;

/** Who the semilla signings are recorded as, in each Organization's signing log. */
const ACTOR = 'system:dgii-session';

interface CachedToken {
  token: string;
  /** When to stop using it, by this server's clock. */
  refreshAt: number;
}

export interface DgiiSessionsDependencies {
  environment: DgiiEnvironment;
  custody: Pick<CertificateCustody, 'sign'>;
  now: () => Date;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

export function createDgiiSessions({ environment, custody, now, fetch }: DgiiSessionsDependencies) {
  /** Keyed by Organization id, taken only from the tenant context. */
  const tokens = new Map<string, CachedToken>();
  /** Token requests in flight, so concurrent callers for one Organization share one semilla. */
  const requests = new Map<string, Promise<CachedToken>>();

  async function obtain(): Promise<CachedToken> {
    const organizationId = currentOrganizationId('A DGII session');
    const startedAt = now().getTime();
    const issued = await requestToken({ environment, fetch }, (digest) =>
      custody.sign({ organizationId, digest, documentRef: 'semilla', actor: ACTOR }),
    );
    // DGII's lifetime (1 hour), measured from when it was asked for: the two clocks may differ.
    const lifetime = issued.expiresAt.getTime() - issued.issuedAt.getTime();
    return { token: issued.token, refreshAt: startedAt + lifetime - REFRESH_MARGIN_MS };
  }

  /**
   * The current tenant's DGII token: the cached one while it has more than `REFRESH_MARGIN_MS` left,
   * otherwise a new one. Throws in platform mode or without a context, and passes on custody's and
   * DGII's refusals.
   */
  async function token(): Promise<string> {
    const key = currentOrganizationId('A DGII session').toHexString();
    const cached = tokens.get(key);
    if (cached && now().getTime() < cached.refreshAt) return cached.token;

    let request = requests.get(key);
    if (!request) {
      request = obtain()
        .then((obtained) => {
          tokens.set(key, obtained);
          return obtained;
        })
        .finally(() => requests.delete(key));
      requests.set(key, request);
    }
    return (await request).token;
  }

  /**
   * Forgets the current tenant's `token` after DGII refused it (401), so the next call obtains a new
   * one. A newer token, obtained meanwhile, is kept.
   */
  function invalidate(token: string): void {
    const key = currentOrganizationId('A DGII session').toHexString();
    if (tokens.get(key)?.token === token) tokens.delete(key);
  }

  return { token, invalidate };
}

export type DgiiSessions = ReturnType<typeof createDgiiSessions>;
