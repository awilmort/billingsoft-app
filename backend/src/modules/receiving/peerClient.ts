import { exchangeSemilla } from '../dgii/authentication';
import { refusalMessage, REQUEST_TIMEOUT_MS, xmlForm } from '../dgii/http';
import type { DigestSigner } from '../dgii/xmlSignature';

/**
 * Calling other taxpayers' peer services (implementation plan 7.2; "Descripción Técnica Emisores
 * Electrónicos"), at the hosts DGII's directory lists for them. Every taxpayer serves the same
 * paths, so the directory holds only each service's host; a URL already ending in the service's
 * path is used as it is. When a taxpayer declares the optional authentication service, BillingSoft
 * first exchanges a semilla signed with the Organization's certificate for a bearer token, as with
 * DGII's own. A service that answers 401 without having declared one is authenticated with at its
 * own host, once: DGII's simulated taxpayer (`testecf/emisorreceptor`) requires a token while its
 * directory example lists no authentication URL.
 */

const PATHS = {
  approval: '/fe/aprobacioncomercial/api/ecf',
  semilla: '/fe/autenticacion/api/semilla',
  validation: '/fe/autenticacion/api/validacioncertificado',
} as const;

/** The taxpayer's service refused the request; `peerMessage` is its own explanation. */
export class PeerRequestError extends Error {
  constructor(
    readonly status: number,
    readonly peerMessage: string,
  ) {
    super(`The taxpayer's service answered ${status}: ${peerMessage}`);
    this.name = 'PeerRequestError';
  }
}

const peerRequestError = async (response: Response) =>
  new PeerRequestError(response.status, await refusalMessage(response));

/** The URL of `path` on the service at `host`, as DGII's directory lists it. */
export function peerUrl(host: string, path: string): string {
  const base = host.trim().replace(/\/+$/, '');
  return base.toLowerCase().endsWith(path) ? base : `${base}${path}`;
}

/** A taxpayer's peer services, as DGII's directory lists them. */
export interface PeerServices {
  approvalUrl?: string | null;
  authenticationUrl?: string | null;
}

export interface PeerClientDependencies {
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

export function createPeerClient({ fetch = globalThis.fetch }: PeerClientDependencies = {}) {
  /** The bearer header of a token from the authentication service at `host`. */
  async function authorization(
    host: string,
    signDigest: DigestSigner,
  ): Promise<Record<string, string>> {
    const { token } = await exchangeSemilla(
      {
        semillaUrl: peerUrl(host, PATHS.semilla),
        validationUrl: peerUrl(host, PATHS.validation),
        refused: peerRequestError,
        fetch,
      },
      signDigest,
    );
    return { Authorization: `bearer ${token}` };
  }

  return {
    /**
     * Sends a signed ACECF to the issuer's approval service, which answers 200 when it accepts it.
     * Throws `PeerRequestError` when the service refuses, and `fetch`'s own errors when it cannot be
     * reached.
     */
    async sendApproval(
      services: PeerServices & { approvalUrl: string },
      { fileName, xml }: { fileName: string; xml: string },
      signDigest: DigestSigner,
    ): Promise<void> {
      const post = (headers: Record<string, string>) =>
        fetch(peerUrl(services.approvalUrl, PATHS.approval), {
          method: 'POST',
          body: xmlForm(fileName, xml),
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      const declared = services.authenticationUrl;
      let response = await post(declared ? await authorization(declared, signDigest) : {});
      if (response.status === 401 && !declared) {
        await response.body?.cancel();
        // Authentication it requires but did not declare: at its own host.
        response = await post(await authorization(services.approvalUrl, signDigest));
      }
      if (!response.ok) throw await peerRequestError(response);
      await response.body?.cancel();
    },
  };
}

export type PeerClient = ReturnType<typeof createPeerClient>;
