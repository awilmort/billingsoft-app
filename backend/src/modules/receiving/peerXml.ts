import { APPROVAL_DECISIONS, ecfTypeSchema } from '@billingsoft/shared';
import { DOMParser, type Element } from '@xmldom/xmldom';
import { z } from 'zod';
import { ACECF_STATES } from './acecf';

/**
 * Reading the XML other taxpayers send BillingSoft's peer endpoints (implementation plan 7.1): an
 * e-CF issued to an Organization, or a buyer's commercial approval (ACECF) of one it issued. The
 * sender is untrusted, so the document is parsed defensively and every field BillingSoft relies on
 * is read from its exact place in DGII's format and checked, never searched for anywhere in it.
 */

/** The document is not one BillingSoft can read as the format it was sent as. */
export class PeerXmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeerXmlError';
  }
}

/**
 * The root element of `xml`, which must be well-formed and named `rootName`. A document type
 * declaration is refused outright: DGII's formats have none, and refusing it rules out entity
 * expansion and external entities whatever the parser would do with them.
 */
export function parsePeerXml(xml: string, rootName: string): Element {
  if (/<!DOCTYPE/i.test(xml)) throw new PeerXmlError('El XML no puede declarar un DOCTYPE.');
  let root: Element | null;
  try {
    root = new DOMParser({
      onError: (level, message) => {
        if (level !== 'warning') throw new Error(message);
      },
    }).parseFromString(xml, 'text/xml').documentElement;
  } catch {
    throw new PeerXmlError('El archivo no es un XML válido.');
  }
  if (root?.localName !== rootName) {
    throw new PeerXmlError(`El XML no es un ${rootName}.`);
  }
  return root;
}

/** The trimmed text of the element at `path` (each step a direct child), if there is one. */
function textAt(root: Element, path: readonly string[]): string | undefined {
  let element: Element | undefined = root;
  for (const name of path) {
    element = Array.from(element.childNodes).find(
      (child): child is Element =>
        child.nodeType === child.ELEMENT_NODE && (child as Element).localName === name,
    );
    if (!element) return undefined;
  }
  const text = element.textContent?.trim();
  return text === '' ? undefined : text;
}

/**
 * The fields at `paths` checked against `schema`, or `PeerXmlError` naming the elements that do
 * not follow `format` (what the document was sent as).
 */
function readFormat<Output>(
  root: Element,
  paths: Record<string, readonly string[]>,
  schema: z.ZodType<Output>,
  format: string,
): Output {
  const fields = Object.fromEntries(
    Object.entries(paths).map(([field, path]) => [field, textAt(root, path)]),
  );
  const result = schema.safeParse(fields);
  if (!result.success) {
    // Named as DGII's format names them: the element each field is read from.
    const elements = result.error.issues.map((issue) => paths[String(issue.path[0])]?.at(-1));
    const named = [...new Set(elements)].join(', ');
    throw new PeerXmlError(`${format} no cumple el formato de la DGII: ${named}.`);
  }
  return result.data;
}

const rncSchema = z.string().regex(/^(\d{9}|\d{11})$/);
const encfSchema = z.string().regex(/^E\d{12}$/);
/** DGII's amounts: digits, with up to two decimals. */
const amountSchema = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/);

/** DGII's `dd-MM-yyyy`, as a real calendar date, read as `YYYY-MM-DD`. */
const dgiiDateSchema = z
  .string()
  .regex(/^\d{2}-\d{2}-\d{4}$/)
  .transform((date) => date.split('-').reverse().join('-'))
  .refine((date) => {
    const parsed = new Date(`${date}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
  });

/** DGII's `dd-MM-yyyy HH:mm:ss`. */
const dgiiDateTimeSchema = z.string().regex(/^\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2}$/);

/** What an acknowledgment (ARECF) names, read from an e-CF even when the rest of it is unusable. */
export interface EcfIdentity {
  issuerRnc: string;
  buyerRnc: string;
  encf: string;
}

const ENCABEZADO = ['Encabezado'] as const;
const ECF_PATHS = {
  type: [...ENCABEZADO, 'IdDoc', 'TipoeCF'],
  encf: [...ENCABEZADO, 'IdDoc', 'eNCF'],
  issuerRnc: [...ENCABEZADO, 'Emisor', 'RNCEmisor'],
  issuerName: [...ENCABEZADO, 'Emisor', 'RazonSocialEmisor'],
  issuedOn: [...ENCABEZADO, 'Emisor', 'FechaEmision'],
  buyerRnc: [...ENCABEZADO, 'Comprador', 'RNCComprador'],
  total: [...ENCABEZADO, 'Totales', 'MontoTotal'],
  itbisTotal: [...ENCABEZADO, 'Totales', 'TotalITBIS'],
  referencedNcf: ['InformacionReferencia', 'NCFModificado'],
} as const;

const ecfIdentitySchema = z.object({
  issuerRnc: rncSchema,
  buyerRnc: rncSchema,
  // An ARECF names the e-NCF as sent; DGII's schema admits 9, 11 or 13 letters and digits.
  encf: z.string().regex(/^([a-zA-Z0-9]{13}|[a-zA-Z0-9]{11}|[a-zA-Z0-9]{9})$/),
});

/** Who issued an e-CF, to whom, and its e-NCF; null when any of them is missing or malformed. */
export function readEcfIdentity(root: Element): EcfIdentity | null {
  const result = ecfIdentitySchema.safeParse({
    issuerRnc: textAt(root, ECF_PATHS.issuerRnc),
    buyerRnc: textAt(root, ECF_PATHS.buyerRnc),
    encf: textAt(root, ECF_PATHS.encf),
  });
  return result.success ? result.data : null;
}

const receivedEcfSchema = z
  .object({
    type: ecfTypeSchema,
    encf: encfSchema,
    issuerRnc: rncSchema,
    issuerName: z.string().max(150),
    issuedOn: dgiiDateSchema,
    buyerRnc: rncSchema,
    total: amountSchema,
    itbisTotal: amountSchema.optional(),
    referencedNcf: z.string().max(19).optional(),
  })
  .refine((ecf) => ecf.encf.slice(1, 3) === ecf.type, { path: ['encf'] });

export type ReceivedEcf = z.infer<typeof receivedEcfSchema>;

/** What BillingSoft keeps of a received e-CF, or `PeerXmlError` when it is not DGII's format. */
export function readReceivedEcf(root: Element): ReceivedEcf {
  return readFormat(root, ECF_PATHS, receivedEcfSchema, 'El e-CF');
}

const DETALLE = ['DetalleAprobacionComercial'] as const;
const ACECF_PATHS = {
  version: [...DETALLE, 'Version'],
  issuerRnc: [...DETALLE, 'RNCEmisor'],
  encf: [...DETALLE, 'eNCF'],
  issuedOn: [...DETALLE, 'FechaEmision'],
  total: [...DETALLE, 'MontoTotal'],
  buyerRnc: [...DETALLE, 'RNCComprador'],
  decision: [...DETALLE, 'Estado'],
  reason: [...DETALLE, 'DetalleMotivoRechazo'],
  decidedAt: [...DETALLE, 'FechaHoraAprobacionComercial'],
} as const;

const acecfSchema = z
  .object({
    version: z.literal('1.0'),
    issuerRnc: rncSchema,
    encf: encfSchema,
    issuedOn: dgiiDateSchema,
    total: z.string().regex(/^\d{1,16}\.\d{2}$/),
    buyerRnc: rncSchema,
    decision: z
      .string()
      .transform((state) => APPROVAL_DECISIONS.find((d) => String(ACECF_STATES[d]) === state))
      .pipe(z.enum(APPROVAL_DECISIONS)),
    reason: z.string().max(250).optional(),
    decidedAt: dgiiDateTimeSchema,
  })
  // DGII: the reason is conditional on a rejection.
  .refine((acecf) => acecf.decision === 'approved' || acecf.reason !== undefined, {
    path: ['reason'],
  })
  .transform(({ version: _version, ...acecf }) => acecf);

export type Acecf = z.infer<typeof acecfSchema>;

/** A buyer's commercial approval, or `PeerXmlError` when it is not DGII's ACECF format. */
export function readAcecf(root: Element): Acecf {
  return readFormat(root, ACECF_PATHS, acecfSchema, 'La aprobación comercial');
}
