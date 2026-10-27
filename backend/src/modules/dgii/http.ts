import type { DgiiEnvironment } from '@billingsoft/shared';
import type { z } from 'zod';

/**
 * How BillingSoft reaches DGII's e-CF web services ("Descripción Técnica Servicios DGII", DGII,
 * January 2026; BILLINGSOFT_ARCHITECTURE.md §3.4): every service lives at
 * `https://{host}/{environment}/{service}/api/...`, on `ecf.dgii.gov.do` except the consumer-invoice
 * summary (RFCE) reception, which is on `fc.dgii.gov.do`.
 */

const ECF_HOST = 'https://ecf.dgii.gov.do';
const FC_HOST = 'https://fc.dgii.gov.do';

const SERVICE_HOSTS = {
  autenticacion: ECF_HOST,
  recepcion: ECF_HOST,
  consultaresultado: ECF_HOST,
  consultaestado: ECF_HOST,
  consultatrackids: ECF_HOST,
  consultadirectorio: ECF_HOST,
  anulacionrangos: ECF_HOST,
  aprobacioncomercial: ECF_HOST,
  recepcionfc: FC_HOST,
} as const;

export type DgiiService = keyof typeof SERVICE_HOSTS;

/** DGII states no timeouts; a request that hangs this long has failed. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** The URL of `path` (after `/api/`) on one of DGII's services, with `query` encoded. */
export function dgiiUrl(
  environment: DgiiEnvironment,
  service: DgiiService,
  path: string,
  query: Record<string, string> = {},
): string {
  const url = new URL(`${SERVICE_HOSTS[service]}/${environment}/${service}/api/${path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}

/** A signed XML document as DGII's services take it: the multipart field `xml`, under its file name. */
export function xmlForm(fileName: string, xml: string): FormData {
  const form = new FormData();
  form.append('xml', new Blob([xml], { type: 'text/xml' }), fileName);
  return form;
}

/** DGII refused a request; `dgiiMessage` is its own explanation, e.g. "Tipo de certificado no admitido". */
export class DgiiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly dgiiMessage: string,
  ) {
    super(`DGII answered ${status}: ${dgiiMessage}`);
    this.name = 'DgiiRequestError';
  }
}

/** The explanation in a JSON error body: DGII's `mensaje`/`error` fields, or ASP.NET's `title`. */
function explanation(body: unknown): string | undefined {
  if (typeof body === 'string') return body;
  if (typeof body !== 'object' || body === null) return undefined;
  const fields = body as Record<string, unknown>;
  const parts = [fields.mensaje, fields.error, fields.title].filter(
    (part): part is string => typeof part === 'string' && part.trim() !== '',
  );
  return parts.length > 0 ? parts.join(': ') : undefined;
}

/**
 * What a refusing service says: DGII answers errors with a JSON string or object, or occasionally
 * plain text or an HTML page, and other taxpayers' services (which follow DGII's conventions) the
 * same. At most 500 characters.
 */
export async function refusalMessage(response: Response): Promise<string> {
  const text = await response.text();
  let message = text;
  try {
    message = explanation(JSON.parse(text)) ?? text;
  } catch {
    // Not JSON: keep the text.
  }
  return message.trim().slice(0, 500);
}

export async function requestError(response: Response): Promise<DgiiRequestError> {
  return new DgiiRequestError(response.status, await refusalMessage(response));
}

/** The response body read as JSON and checked against `schema`; `what` names it in the error. */
export async function readJson<T>(response: Response, schema: z.ZodType<T>, what: string) {
  const result = schema.safeParse(await response.json().catch(() => undefined));
  if (!result.success) throw new Error(`DGII returned ${what} of an unexpected shape`);
  return result.data;
}
