import { CONSUMER_INVOICE_THRESHOLD } from '@billingsoft/shared';
import { DOMImplementation, DOMParser, type Element } from '@xmldom/xmldom';
import Big from 'big.js';
import { serializeElement, XML_DECLARATION } from '../dgii/xmlWriter';
import { elementBuilder, type GeneratedEcf } from './ecfXml';

/**
 * The consumer-invoice summary (RFCE, implementation plan 3.2): what DGII receives instead of a
 * type-32 e-CF under DOP 250,000, per its "Formato Resumen Factura Consumo Electrónica" v1.0 and
 * `RFCE 32 v.1.0.xsd`. It is built from the signed e-CF itself, so it cannot say anything the
 * document does not; the e-CF is kept by the issuer, never sent.
 */

/** The RFCE's fields, in its schema's order, by the e-CF section they are copied from. */
const RFCE_FIELDS = {
  IdDoc: ['TipoeCF', 'eNCF', 'TipoIngresos', 'TipoPago', 'TablaFormasPago'],
  Emisor: ['RNCEmisor', 'RazonSocialEmisor', 'FechaEmision'],
  Comprador: ['RNCComprador', 'IdentificadorExtranjero', 'RazonSocialComprador'],
  Totales: [
    'MontoGravadoTotal',
    'MontoGravadoI1',
    'MontoGravadoI2',
    'MontoGravadoI3',
    'MontoExento',
    'TotalITBIS',
    'TotalITBIS1',
    'TotalITBIS2',
    'TotalITBIS3',
    'MontoImpuestoAdicional',
    'ImpuestosAdicionales',
    'MontoTotal',
    'MontoNoFacturable',
    'MontoPeriodo',
  ],
} as const;

/** The document cannot be summarized as given. */
export class RfceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RfceError';
  }
}

/** What transmission needs to know about a signed e-CF. */
export interface EcfFacts {
  type: string;
  encf: string;
  issuerRnc: string;
  /** `MontoTotal`, DOP. */
  total: Big;
}

function parse(xml: string) {
  const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  if (!root) throw new RfceError('Not an XML document');
  return root;
}

/** The first descendant of `parent` called `name`. */
const find = (parent: Element, name: string): Element | undefined =>
  parent.getElementsByTagName(name)[0] ?? undefined;

/** The text of `parent`'s descendant `name`; throws when it is missing. */
function text(parent: Element, name: string): string {
  const value = find(parent, name)?.textContent;
  if (!value) throw new RfceError(`The e-CF has no ${name}`);
  return value;
}

/** The facts transmission routes on, read from a generated e-CF. */
export function ecfFacts(ecfXml: string): EcfFacts {
  const encabezado = find(parse(ecfXml), 'Encabezado');
  if (!encabezado) throw new RfceError('The e-CF has no Encabezado');
  return {
    type: text(encabezado, 'TipoeCF'),
    encf: text(encabezado, 'eNCF'),
    issuerRnc: text(encabezado, 'RNCEmisor'),
    total: new Big(text(encabezado, 'MontoTotal')),
  };
}

/** Whether DGII takes this e-CF as a summary (RFCE): a type 32 under DOP 250,000. */
export function requiresSummary({ type, total }: EcfFacts): boolean {
  return type === '32' && total.lt(CONSUMER_INVOICE_THRESHOLD);
}

/**
 * A signed document's security code: the first six characters of its SignatureValue, which DGII
 * asks for in the RFCE (`CodigoSeguridadeCF`), status lookups and the printed QR.
 */
export function securityCode(signedXml: string): string {
  const signatureValue = find(parse(signedXml), 'SignatureValue')?.textContent?.trim();
  if (!signatureValue) throw new RfceError('The document is not signed');
  return signatureValue.slice(0, 6);
}

/** The unsigned RFCE of a signed type-32 e-CF under DOP 250,000, named like the e-CF. */
export function buildRfce(signedEcfXml: string): GeneratedEcf {
  const facts = ecfFacts(signedEcfXml);
  if (!requiresSummary(facts)) {
    throw new RfceError(`Only a type 32 under DOP 250,000 is summarized, not ${facts.encf}`);
  }
  const ecf = parse(signedEcfXml);
  const encabezado = find(ecf, 'Encabezado')!;
  const document = new DOMImplementation().createDocument(null, 'RFCE', null);
  const { node, leaf, always, required } = elementBuilder(document);
  const copy = (section: keyof typeof RFCE_FIELDS, build = node) => {
    const source = find(encabezado, section);
    return build(
      section,
      ...RFCE_FIELDS[section].map((name) => {
        const element = source && find(source, name);
        const copied = element && document.importNode(element, true);
        // The summary's additional taxes state no rate: it is the e-CF's alone.
        for (const rate of Array.from(
          copied?.getElementsByTagName('TasaImpuestoAdicional') ?? [],
        )) {
          rate.parentNode!.removeChild(rate);
        }
        return copied;
      }),
    );
  };

  const root = document.documentElement!;
  root.appendChild(
    required(
      node(
        'Encabezado',
        leaf('Version', '1.0'),
        required(copy('IdDoc'), 'IdDoc'),
        required(copy('Emisor'), 'Emisor'),
        // An anonymous final consumer leaves the e-CF's `Comprador` empty, and so the summary's.
        copy('Comprador', always),
        required(copy('Totales'), 'Totales'),
        leaf('CodigoSeguridadeCF', securityCode(signedEcfXml)),
      ),
      'Encabezado',
    ),
  );
  return {
    fileName: `${facts.issuerRnc}${facts.encf}.xml`,
    xml: XML_DECLARATION + serializeElement(root),
  };
}
