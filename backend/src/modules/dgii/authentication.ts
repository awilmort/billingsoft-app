import type { DgiiEnvironment } from '@billingsoft/shared';
import { z } from 'zod';
import { dgiiUrl, readJson, REQUEST_TIMEOUT_MS, requestError, xmlForm } from './http';
import { signXml, type DigestSigner } from './xmlSignature';

const tokenResponseSchema = z.object({
  token: z.string().min(1),
  expira: z.string().min(1),
  expedido: z.string().min(1),
});

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`DGII returned an unreadable date: ${value}`);
  return date;
}

/** A DGII session token: sent as `Authorization: bearer <token>` until it expires (1 hour). */
export interface DgiiToken {
  token: string;
  /** When DGII issued it and when it expires, by DGII's clock. */
  issuedAt: Date;
  expiresAt: Date;
}

export interface DgiiClientOptions {
  environment: DgiiEnvironment;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

/** Where a semilla is fetched and exchanged, and how a refusal there becomes an error. */
export interface SemillaExchange {
  semillaUrl: string;
  validationUrl: string;
  refused: (response: Response) => Promise<Error>;
  fetch: typeof fetch;
}

/**
 * The token-for-signed-semilla exchange DGII's authentication service defines and other taxpayers'
 * optional authentication services copy ("Descripción Técnica Emisores Electrónicos"): fetches a
 * semilla, signs it (xmlSignature.ts) with `signDigest` and exchanges it for a bearer token.
 */
export async function exchangeSemilla(
  { semillaUrl, validationUrl, refused, fetch }: SemillaExchange,
  signDigest: DigestSigner,
): Promise<DgiiToken> {
  const semilla = await fetch(semillaUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!semilla.ok) throw await refused(semilla);

  const signedSemilla = await signXml(await semilla.text(), signDigest);
  const response = await fetch(validationUrl, {
    method: 'POST',
    body: xmlForm('semilla.xml', signedSemilla),
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw await refused(response);

  const body = await readJson(response, tokenResponseSchema, 'a token response');
  return {
    token: body.token,
    issuedAt: parseDate(body.expedido),
    expiresAt: parseDate(body.expira),
  };
}

/**
 * Obtains a DGII session token for the taxpayer whose certificate `signDigest` signs with
 * (BILLINGSOFT_ARCHITECTURE.md §3.4). DGII accepting it is DGII accepting BillingSoft's signature.
 * Per Organization, never shared (Locked-in Decision #4): sessions.ts caches it for the
 * Organization that signed it.
 */
export function requestToken(
  { environment, fetch = globalThis.fetch }: DgiiClientOptions,
  signDigest: DigestSigner,
): Promise<DgiiToken> {
  return exchangeSemilla(
    {
      semillaUrl: dgiiUrl(environment, 'autenticacion', 'autenticacion/semilla'),
      validationUrl: dgiiUrl(environment, 'autenticacion', 'autenticacion/validarsemilla'),
      refused: requestError,
      fetch,
    },
    signDigest,
  );
}
