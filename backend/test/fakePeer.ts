import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { verifiesXmlSignature } from './xmlSignature';

/**
 * Stands in for another taxpayer's peer services ("Descripción Técnica Emisores Electrónicos") in
 * tests: the commercial-approval service, and — when `requiresAuthentication` — the optional
 * authentication service, which issues a token for a semilla signed with a certificate it can
 * verify, and without which the approval service answers 401, as DGII's own simulated taxpayer
 * (`testecf/emisorreceptor`) does.
 */

export const PEER_HOST = 'peer.example.com';

const SEMILLA = readFileSync(new URL('fixtures/xmldsig/semilla.xml', import.meta.url), 'utf8');

export interface PeerCall {
  path: string;
  method: string;
  authorization?: string;
  xml?: string;
  fileName?: string;
}

const certificateOf = (xml: string) =>
  new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('X509Certificate')[0]
    ?.textContent ?? '';

export class FakePeer {
  readonly calls: PeerCall[] = [];
  requiresAuthentication = false;
  /** The statuses of the next approval answers, in order; 200 once they run out. */
  readonly approvalStatuses: number[] = [];
  /** When set, the next request fails like a network error. */
  failNext?: Error;
  private readonly tokens = new Set<string>();

  approvalsReceived(): PeerCall[] {
    return this.calls.filter((call) => call.path === '/fe/aprobacioncomercial/api/ecf');
  }

  readonly fetch: typeof fetch = async (input, init) => {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    const url = new URL(input instanceof Request ? input.url : String(input));
    const file = init?.body instanceof FormData ? (init.body.get('xml') as File | null) : null;
    const call: PeerCall = {
      path: url.pathname,
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).get('Authorization') ?? undefined,
      xml: file ? await file.text() : undefined,
      fileName: file?.name,
    };
    this.calls.push(call);
    return this.answer(call);
  };

  private answer(call: PeerCall): Response {
    switch (call.path) {
      case '/fe/autenticacion/api/semilla':
        return new Response(SEMILLA.replace(/<valor>[^<]*/, `<valor>${randomUUID()}`));
      case '/fe/autenticacion/api/validacioncertificado': {
        const xml = call.xml ?? '';
        const certificate = Buffer.from(certificateOf(xml), 'base64');
        if (!verifiesXmlSignature(xml, certificate)) {
          return Response.json('La firma no es válida', { status: 400 });
        }
        const token = randomUUID();
        this.tokens.add(token);
        return Response.json({
          token,
          expedido: new Date().toISOString(),
          expira: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      case '/fe/aprobacioncomercial/api/ecf': {
        const token = call.authorization?.replace(/^bearer /i, '');
        if (this.requiresAuthentication && !(token && this.tokens.has(token))) {
          return new Response(null, { status: 401 });
        }
        const status = this.approvalStatuses.shift() ?? 200;
        return new Response(status === 200 ? null : 'Aprobación rechazada por el receptor', {
          status,
        });
      }
      default:
        return new Response(null, { status: 404 });
    }
  }
}

/** A `fetch` that sends each host's requests to its stand-in. */
export function fetchByHost(hosts: Record<string, typeof fetch>): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const target = hosts[url.host];
    if (!target) throw new Error(`No stand-in for ${url.host}`);
    return target(input, init);
  };
}
