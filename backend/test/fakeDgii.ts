import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { verifiesXmlSignature } from './xmlSignature';

/**
 * Stands in for DGII's e-CF web services in tests, strictly where tenant isolation is at stake, as
 * DGII is (Locked-in Decision #4): a token is issued only to the RNC whose registered certificate
 * signed the semilla, and a submission or TrackId lookup made with one RNC's token about another
 * RNC's document is refused. Anything a test does not configure answers like a healthy DGII.
 */

const SEMILLA = readFileSync(new URL('fixtures/xmldsig/semilla.xml', import.meta.url), 'utf8');

export interface DgiiCall {
  /** The environment segment of the URL, e.g. `testecf`. */
  environment: string;
  /** The service segment of the URL, e.g. `recepcion`, and the path after `/api/`. */
  service: string;
  path: string;
  host: string;
  method: string;
  query: Record<string, string>;
  /** The RNC the presented token was issued to. */
  rnc?: string;
  /** The posted XML document, if any. */
  xml?: string;
  fileName?: string;
}

/** A consultaresultado / RFCE answer, as DGII's JSON. */
export type DgiiAnswer = Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const textOf = (xml: string, tag: string) =>
  new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(tag)[0]?.textContent ?? '';

export class FakeDgii {
  readonly calls: DgiiCall[] = [];
  /** DGII's clock, which tests may set apart from BillingSoft's. */
  now = () => new Date();
  tokenLifetimeMs = 60 * 60_000;
  /** Answers of consultaresultado per TrackId, consumed in order; the last one repeats. */
  readonly results = new Map<string, DgiiAnswer[]>();
  rfceAnswer: DgiiAnswer = {
    codigo: 1,
    estado: 'Aceptado',
    mensajes: [],
    secuenciaUtilizada: true,
  };
  annulmentAnswer: DgiiAnswer = {
    codigo: '1',
    nombre: 'Anulación recibida',
    mensajes: ['Las secuencias fueron anuladas correctamente'],
  };
  /** Recepción de aprobación comercial's answer to a buyer's ACECF. */
  approvalAnswer: DgiiAnswer = {
    mensaje: [],
    estado: 'Aprobación comercial aprobada',
    codigo: '1',
  };
  /** Answers of the lookups, by service; tests set what DGII would say. */
  readonly lookups = new Map<string, unknown>();
  /** When set, the next request fails like a network error. */
  failNext?: Error;
  /** When set, the next authenticated request to `service` gets this refusal instead. */
  refuseNext?: { service: string; status: number; body: unknown };

  private readonly taxpayers = new Map<string, string>();
  private readonly tokens = new Map<string, string>();
  private readonly trackIdOwners = new Map<string, string>();

  /** Lets the holder of `certificateDer` authenticate as `rnc`, as DGII's registry would. */
  register(certificateDer: Buffer, rnc: string): void {
    this.taxpayers.set(certificateDer.toString('base64'), rnc);
  }

  /** Makes DGII stop accepting `token`, as if it had expired early. */
  revoke(token: string): void {
    this.tokens.delete(token);
  }

  /** The RNC a token was issued to. */
  rncOf(token: string): string | undefined {
    return this.tokens.get(token);
  }

  callsTo(service: string): DgiiCall[] {
    return this.calls.filter((call) => call.service === service);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    const url = new URL(input instanceof Request ? input.url : String(input));
    const [, environment = '', service = '', , ...rest] = url.pathname.split('/');
    const method = init?.method ?? 'GET';
    const file = init?.body instanceof FormData ? (init.body.get('xml') as File | null) : null;
    const token = new Headers(init?.headers).get('Authorization')?.replace(/^bearer /i, '');
    const call: DgiiCall = {
      environment,
      service,
      path: rest.join('/'),
      host: url.host,
      method,
      query: Object.fromEntries(url.searchParams),
      rnc: token ? this.tokens.get(token) : undefined,
      xml: file ? await file.text() : undefined,
      fileName: file?.name,
    };
    this.calls.push(call);
    return this.answer(call, token);
  };

  private answer(call: DgiiCall, token: string | undefined): Response {
    if (call.service === 'autenticacion') return this.authenticate(call);
    if (!token || !call.rnc) return json('Token inválido', 401);
    if (this.refuseNext?.service === call.service) {
      const { status, body } = this.refuseNext;
      this.refuseNext = undefined;
      return json(body, status);
    }

    switch (call.service) {
      case 'recepcion':
      case 'recepcionfc': {
        const xml = call.xml ?? '';
        if (textOf(xml, 'RNCEmisor') !== call.rnc) {
          return json({ trackId: null, error: 'El RNC del token no corresponde al emisor' }, 400);
        }
        if (call.service === 'recepcionfc') return json(this.rfceAnswer);
        const trackId = randomUUID();
        this.trackIdOwners.set(trackId, call.rnc);
        return json({ trackId, error: null, mensaje: null });
      }
      case 'anulacionrangos':
        if (textOf(call.xml ?? '', 'RncEmisor') !== call.rnc) {
          return json('El RNC del certificado no está delegado para realizar transacciones', 400);
        }
        return json({ rnc: call.rnc, ...this.annulmentAnswer });
      case 'aprobacioncomercial':
        if (textOf(call.xml ?? '', 'RNCComprador') !== call.rnc) {
          return json('El RNC del certificado no está delegado para realizar transacciones', 400);
        }
        return json(this.approvalAnswer);
      case 'consultaresultado': {
        const trackId = call.query.trackid ?? '';
        if (this.trackIdOwners.get(trackId) !== call.rnc) {
          return json({ trackId, codigo: 0, estado: 'No encontrado', mensajes: [] });
        }
        const answers = this.results.get(trackId) ?? [];
        const answer =
          (answers.length > 1 ? answers.shift() : answers[0]) ??
          ({ codigo: 1, estado: 'Aceptado', mensajes: [] } satisfies DgiiAnswer);
        return json({ trackId, rnc: call.rnc, ...answer });
      }
      default:
        return json(this.lookups.get(call.service) ?? []);
    }
  }

  private authenticate(call: DgiiCall): Response {
    if (call.path.endsWith('semilla') && call.method === 'GET') {
      return new Response(SEMILLA.replace(/<valor>[^<]*/, `<valor>${randomUUID()}`));
    }
    const xml = call.xml ?? '';
    const certificate = textOf(xml, 'X509Certificate');
    const rnc = this.taxpayers.get(certificate);
    if (!rnc || !verifiesXmlSignature(xml, Buffer.from(certificate, 'base64'))) {
      return json('Tipo de certificado no admitido', 400);
    }
    const token = `token-${rnc}-${randomUUID()}`;
    this.tokens.set(token, rnc);
    const issuedAt = this.now();
    return json({
      token,
      expedido: issuedAt.toISOString(),
      expira: new Date(issuedAt.getTime() + this.tokenLifetimeMs).toISOString(),
    });
  }
}
