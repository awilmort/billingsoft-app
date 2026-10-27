import type { DgiiEnvironment } from '@billingsoft/shared';
import { z } from 'zod';
import {
  DgiiRequestError,
  dgiiUrl,
  readJson,
  REQUEST_TIMEOUT_MS,
  requestError,
  xmlForm,
  type DgiiService,
} from './http';
import type { DgiiSessions } from './sessions';

/**
 * DGII's authenticated e-CF services (implementation plan 3.2–3.3), as "Descripción Técnica
 * Servicios DGII" (January 2026) documents them. Every call carries the current tenant's own
 * session token (sessions.ts); a token DGII refuses (401) is replaced once and the call retried.
 * Responses are checked against DGII's documented shapes and translated to BillingSoft's terms.
 */

/**
 * A document's validation status at DGII: its `codigo` 0–4, or the same words as `estado`.
 * `in_process` means DGII has not finished; `not_found` that it has no record of it (yet).
 */
export const DGII_STATUSES = [
  'not_found',
  'accepted',
  'rejected',
  'in_process',
  'conditionally_accepted',
] as const;

export type DgiiStatus = (typeof DGII_STATUSES)[number];

/** DGII's `estado` words, lowercased and without accents. */
const STATUS_WORDS: Record<string, DgiiStatus> = {
  'no encontrado': 'not_found',
  aceptado: 'accepted',
  rechazado: 'rejected',
  'en proceso': 'in_process',
  'aceptado condicional': 'conditionally_accepted',
};

const statusCode = z
  .union([z.number(), z.string().regex(/^\d$/).transform(Number)])
  .pipe(z.number().int().min(0).max(4))
  .transform((code) => DGII_STATUSES[code]!);

const statusWord = z.string().transform((word, ctx) => {
  const status =
    STATUS_WORDS[
      word
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .trim()
        .toLowerCase()
    ];
  if (!status) {
    ctx.addIssue({ code: 'custom', message: `unknown status "${word}"` });
    return z.NEVER;
  }
  return status;
});

/** Text DGII may send as null or leave out; absent either way. */
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);

/** DGII's validation messages; `codigo` is a number in some services and a string in others. */
const messagesSchema = z
  .array(z.object({ codigo: z.union([z.number(), z.string()]).nullish(), valor: optionalText }))
  .nullish()
  .transform((messages) =>
    (messages ?? []).map(({ codigo, valor }) => ({
      code: codigo === null || codigo === undefined ? undefined : String(codigo),
      message: valor ?? '',
    })),
  );

export type DgiiMessage = z.output<typeof messagesSchema>[number];

const submissionResponseSchema = z.object({
  trackId: optionalText,
  error: optionalText,
  mensaje: optionalText,
});

/** Recepción RFCE: validated on receipt, so it answers with the outcome rather than a TrackId. */
const rfceResponseSchema = z
  .object({
    codigo: statusCode,
    estado: optionalText,
    mensajes: messagesSchema,
    encf: optionalText,
    secuenciaUtilizada: z.boolean().nullish(),
  })
  .transform((body) => ({
    status: body.codigo,
    messages: body.mensajes,
    encf: body.encf,
    sequenceUsed: body.secuenciaUtilizada ?? undefined,
  }));

export type RfceResult = z.output<typeof rfceResponseSchema>;

/** Consulta resultado. The JSON example says `eNCF`, the XML one `encf`: either is accepted. */
const resultResponseSchema = z
  .object({
    trackId: optionalText,
    codigo: statusCode,
    estado: optionalText,
    rnc: optionalText,
    eNCF: optionalText,
    encf: optionalText,
    secuenciaUtilizada: z.boolean().nullish(),
    fechaRecepcion: optionalText,
    mensajes: messagesSchema,
  })
  .transform((body) => ({
    status: body.codigo,
    messages: body.mensajes,
    encf: body.eNCF ?? body.encf,
    /**
     * DGII's `secuenciaUtilizada`: false only for a rejection that leaves the e-NCF free to reuse
     * (invalid signature or structure, unauthorized signer or e-NCF, and the like).
     */
    sequenceUsed: body.secuenciaUtilizada ?? undefined,
    receivedAt: body.fechaRecepcion,
  }));

export type SubmissionResult = z.output<typeof resultResponseSchema>;

/** Consulta trackIds: every submission of one e-NCF, in DGII's order; a list, or a single object. */
const trackIdsResponseSchema = z
  .union([
    z.array(z.object({ trackId: z.string(), estado: statusWord, fechaRecepcion: optionalText })),
    z.object({ trackId: z.string(), estado: statusWord, fechaRecepcion: optionalText }),
  ])
  .transform((body) =>
    (Array.isArray(body) ? body : [body]).map((entry) => ({
      trackId: entry.trackId,
      status: entry.estado,
      receivedAt: entry.fechaRecepcion,
    })),
  );

export type TrackIdEntry = z.output<typeof trackIdsResponseSchema>[number];

const amount = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => (value === null || value === undefined ? undefined : String(value)));

/** Consulta estado: a document's validity, by its issuer's RNC and e-NCF. */
const documentStatusResponseSchema = z
  .object({
    codigo: statusCode,
    estado: optionalText,
    rncEmisor: optionalText,
    ncfElectronico: optionalText,
    montoTotal: amount,
    totalITBIS: amount,
    fechaEmision: optionalText,
    fechaFirma: optionalText,
    rncComprador: optionalText,
    codigoSeguridad: optionalText,
    idExtranjero: optionalText,
  })
  .transform((body) => ({
    status: body.codigo,
    issuerRnc: body.rncEmisor,
    encf: body.ncfElectronico,
    total: body.montoTotal,
    totalItbis: body.totalITBIS,
    issuedOn: body.fechaEmision,
    signedAt: body.fechaFirma,
    buyerRnc: body.rncComprador,
    securityCode: body.codigoSeguridad,
    foreignBuyerId: body.idExtranjero,
  }));

export type DocumentStatus = z.output<typeof documentStatusResponseSchema>;

/** Consulta directorio: electronic issuers and their reception/approval/authentication URLs. */
const directoryResponseSchema = z
  .array(
    z.object({
      nombre: z.string(),
      rnc: z.string(),
      urlRecepcion: optionalText,
      urlAceptacion: optionalText,
      urlOpcional: optionalText,
    }),
  )
  .nullish()
  .transform((entries) =>
    (entries ?? []).map((entry) => ({
      rnc: entry.rnc.trim(),
      name: entry.nombre,
      receptionUrl: entry.urlRecepcion,
      approvalUrl: entry.urlAceptacion,
      authenticationUrl: entry.urlOpcional,
    })),
  );

export type DirectoryListing = z.output<typeof directoryResponseSchema>[number];

/**
 * Anulación de rangos: DGII's answer to an ANECF, verbatim. DGII documents its messages but not its
 * codes, so the caller reads both (annulment.service.ts).
 */
const annulmentResponseSchema = z
  .object({
    rnc: optionalText,
    codigo: z.union([z.string(), z.number()]).nullish(),
    nombre: optionalText,
    mensajes: z
      .array(
        z.union([z.string(), z.object({ valor: optionalText }).transform((m) => m.valor ?? '')]),
      )
      .nullish(),
  })
  .transform((body) => ({
    code: body.codigo === null || body.codigo === undefined ? undefined : String(body.codigo),
    name: body.nombre,
    messages: body.mensajes ?? [],
  }));

export type AnnulmentResponse = z.output<typeof annulmentResponseSchema>;

/** DGII's `estado`/`codigo` for an approval it validated: 1, or the words "…aprobada". */
const isApprovalAccepted = (value: string | number | null | undefined) =>
  value !== null && value !== undefined && /^\s*1\s*$|aprobada/i.test(String(value));

/**
 * Recepción de aprobación comercial: accepted (estado 1) when DGII validated the buyer's approval
 * or rejection, otherwise not (2: the invoice was not found, or is not a valid e-CF for it), and
 * DGII's explanation. `mensaje` is documented as a list; a single string is accepted too.
 */
const approvalResponseSchema = z
  .object({
    mensaje: z.union([z.array(z.string()), z.string()]).nullish(),
    estado: z.union([z.string(), z.number()]).nullish(),
    codigo: z.union([z.string(), z.number()]).nullish(),
  })
  .transform((body) => ({
    accepted: isApprovalAccepted(body.codigo) || isApprovalAccepted(body.estado),
    messages: [body.mensaje ?? []].flat().filter((message) => message.trim() !== ''),
  }));

export type ApprovalResult = z.output<typeof approvalResponseSchema>;

export interface DocumentStatusQuery {
  issuerRnc: string;
  encf: string;
  /** Conditional at DGII: the buyer's RNC, when the document has one. */
  buyerRnc?: string;
  /** Conditional at DGII: the first six characters of the document's SignatureValue. */
  securityCode?: string;
}

export interface DgiiClientDependencies {
  environment: DgiiEnvironment;
  sessions: DgiiSessions;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

interface CallOptions {
  query?: Record<string, string>;
  /** Posts this form instead of a GET. */
  form?: FormData;
}

export function createDgiiClient({
  environment,
  sessions,
  fetch = globalThis.fetch,
}: DgiiClientDependencies) {
  /** One authenticated call: DGII's answer if it succeeded, `DgiiRequestError` otherwise. */
  async function call(
    service: DgiiService,
    path: string,
    { query, form }: CallOptions = {},
  ): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const token = await sessions.token();
      const response = await fetch(dgiiUrl(environment, service, path, query), {
        method: form ? 'POST' : 'GET',
        body: form,
        headers: { Accept: 'application/json', Authorization: `bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 401 && attempt === 1) {
        await response.body?.cancel();
        sessions.invalidate(token);
        continue;
      }
      if (!response.ok) throw await requestError(response);
      return response;
    }
  }

  return {
    /** Recepción e-CF: the TrackId DGII gives the signed document, to poll `result` with. */
    async submitEcf(fileName: string, xml: string): Promise<string> {
      const response = await call('recepcion', 'facturaselectronicas', {
        form: xmlForm(fileName, xml),
      });
      const body = await readJson(response, submissionResponseSchema, 'a submission response');
      if (!body.trackId) {
        throw new DgiiRequestError(
          response.status,
          [body.error, body.mensaje].filter(Boolean).join(': ') || 'No TrackId was returned',
        );
      }
      return body.trackId;
    },

    /** Recepción RFCE: a type-32 summary under DOP 250,000, validated on receipt. */
    async submitRfce(fileName: string, xml: string): Promise<RfceResult> {
      const response = await call('recepcionfc', 'recepcion/ecf', {
        form: xmlForm(fileName, xml),
      });
      return readJson(response, rfceResponseSchema, 'an RFCE response');
    },

    /** Consulta resultado: where DGII's validation of one submission stands. */
    async result(trackId: string): Promise<SubmissionResult> {
      const response = await call('consultaresultado', 'consultas/estado', {
        query: { trackid: trackId },
      });
      return readJson(response, resultResponseSchema, 'a submission result');
    },

    /** Consulta trackIds: every submission of one of the current tenant's e-NCFs. */
    async trackIds(issuerRnc: string, encf: string): Promise<TrackIdEntry[]> {
      const response = await call('consultatrackids', 'trackids/consulta', {
        query: { rncemisor: issuerRnc, encf },
      });
      return readJson(response, trackIdsResponseSchema, 'a TrackId list');
    },

    /** Consulta estado: a document's validity, the tenant being its issuer's or buyer's delegate. */
    async documentStatus(query: DocumentStatusQuery): Promise<DocumentStatus> {
      const response = await call('consultaestado', 'consultas/estado', {
        query: {
          rncemisor: query.issuerRnc,
          ncfelectronico: query.encf,
          ...(query.buyerRnc && { rnccomprador: query.buyerRnc }),
          ...(query.securityCode && { codigoseguridad: query.securityCode }),
        },
      });
      return readJson(response, documentStatusResponseSchema, 'a document status');
    },

    /** Anulación de rangos: cancels e-NCFs that were never used or never sent (a signed ANECF). */
    async annulRanges(fileName: string, xml: string): Promise<AnnulmentResponse> {
      const response = await call('anulacionrangos', 'operaciones/anularrango', {
        form: xmlForm(fileName, xml),
      });
      return readJson(response, annulmentResponseSchema, 'an annulment response');
    },

    /** Recepción de aprobación comercial: the copy DGII requires of a buyer's signed ACECF. */
    async submitApproval(fileName: string, xml: string): Promise<ApprovalResult> {
      const response = await call('aprobacioncomercial', 'aprobacioncomercial', {
        form: xmlForm(fileName, xml),
      });
      return readJson(response, approvalResponseSchema, 'an approval response');
    },

    /** Consulta directorio, listado: every authorized electronic issuer. */
    async directory(): Promise<DirectoryListing[]> {
      const response = await call('consultadirectorio', 'consultas/listado');
      return readJson(response, directoryResponseSchema, 'a directory listing');
    },

    /** Consulta directorio por RNC: one issuer's entry, or none when it is not an electronic issuer. */
    async directoryEntry(rnc: string): Promise<DirectoryListing | undefined> {
      let response: Response;
      try {
        response = await call('consultadirectorio', 'consultas/obtenerdirectorioporrnc', {
          query: { RNC: rnc },
        });
      } catch (err) {
        if (err instanceof DgiiRequestError && err.status === 404) return undefined;
        throw err;
      }
      if (response.status === 204) return undefined;
      const entries = await readJson(response, directoryResponseSchema, 'a directory entry');
      return entries.find((entry) => entry.rnc === rnc);
    },
  };
}

export type DgiiClient = ReturnType<typeof createDgiiClient>;
