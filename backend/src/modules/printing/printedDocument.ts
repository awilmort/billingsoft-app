import {
  CONTINGENCY_LEGEND,
  ECF_TYPE_RULES,
  ecfTypeSchema,
  type DgiiEnvironment,
} from '@billingsoft/shared';
import { DOMParser, type Element } from '@xmldom/xmldom';
import Big from 'big.js';
import { securityCode } from '../ecf/rfce';
import { EXEMPT_INDICATOR, ITBIS_RATES } from '../ecf/totals';
import { timbreUrl } from './timbre';

/**
 * What the printed representation of an issued document shows (implementation plan 6.2; "Informe
 * Técnico e-CF" §18), read from its signed XML, so that the print can never say anything the
 * signed document does not. Amounts are printed as the XML states them; only each line's ITBIS,
 * which DGII asks the print to show but the XML totals by rate, is computed.
 */

export interface PrintedLine {
  quantity: string;
  /** Printed as "E" beside the description. */
  exempt: boolean;
  name: string;
  unitPrice: string;
  /** The line's ITBIS, for taxed lines: its amount at its rate, rounded half up. */
  itbis?: string;
  amount: string;
}

export interface PrintedDocument {
  /** The type in words, as DGII requires. */
  typeName: string;
  encf: string;
  /** `dd-MM-yyyy`, where the type's ranges expire. */
  sequenceExpiresOn?: string;
  /** What a note modifies, and why in words. */
  reference?: { ncf: string; modification: string };
  issuer: { tradeName?: string; razonSocial: string; rnc: string; address: string };
  /** `dd-MM-yyyy`. */
  issuedOn: string;
  buyer?: { razonSocial?: string; rnc?: string; foreignId?: string };
  lines: PrintedLine[];
  totals: {
    taxed?: string;
    exempt?: string;
    itbis?: string;
    total: string;
    itbisWithheld?: string;
    isrWithheld?: string;
  };
  /** The legend of a document issued in contingency. */
  contingencyLegend?: string;
  securityCode: string;
  /** `dd-MM-yyyy HH:mm:ss`. */
  signedAt: string;
  /** What the QR code holds. */
  timbreUrl: string;
}

/** `CodigoModificacion` in words, as the printed document states it (§18.2.1). */
const MODIFICATIONS_IN_WORDS: Record<string, string> = {
  '1': 'Anula el NCF modificado',
  '2': 'Corrige texto del comprobante fiscal modificado',
  '3': 'Corrige montos del NCF modificado',
  '4': 'Reemplazo NCF emitido en contingencia',
  '5': 'Referencia factura de consumo electrónica',
};

/** Each ITBIS rate, by its `IndicadorFacturacion`. */
const RATE_BY_INDICATOR = new Map<string, number>(
  Object.values(ITBIS_RATES).map(({ indicator, rate }) => [String(indicator), rate]),
);

const first = (parent: Element, name: string): Element | undefined =>
  parent.getElementsByTagName(name)[0] ?? undefined;
const optionalText = (parent: Element, name: string) =>
  first(parent, name)?.textContent ?? undefined;

function text(parent: Element, name: string): string {
  const value = optionalText(parent, name);
  if (value === undefined) throw new Error(`The signed document has no ${name}`);
  return value;
}

function line(item: Element): PrintedLine {
  const indicator = text(item, 'IndicadorFacturacion');
  const amount = text(item, 'MontoItem');
  const rate = RATE_BY_INDICATOR.get(indicator);
  return {
    quantity: text(item, 'CantidadItem'),
    exempt: indicator === String(EXEMPT_INDICATOR),
    name: text(item, 'NombreItem'),
    unitPrice: text(item, 'PrecioUnitarioItem'),
    itbis:
      rate === undefined
        ? undefined
        : new Big(amount).times(rate).div(100).round(2, Big.roundHalfUp).toFixed(2),
    amount,
  };
}

export interface PrintOptions {
  /** The DGII environment the document is checked against. */
  environment: DgiiEnvironment;
  /** Issued in contingency (plan 9.1): the print carries the legend DGII requires. */
  contingency?: boolean;
  /** DGII received it as its summary (RFCE): the QR points at the consumer-invoice timbre. */
  summarized: boolean;
}

/** The printed representation of a signed e-CF. */
export function printedDocument(
  signedXml: string,
  { environment, summarized, contingency }: PrintOptions,
): PrintedDocument {
  const root = new DOMParser().parseFromString(signedXml, 'text/xml').documentElement;
  if (!root) throw new Error('Not an XML document');
  const encabezado = first(root, 'Encabezado')!;
  const emisor = first(encabezado, 'Emisor')!;
  const comprador = first(encabezado, 'Comprador');
  const totales = first(encabezado, 'Totales')!;
  const referencia = first(root, 'InformacionReferencia');

  const type = ecfTypeSchema.parse(text(encabezado, 'TipoeCF'));
  const encf = text(encabezado, 'eNCF');
  const issuer = {
    tradeName: optionalText(emisor, 'NombreComercial'),
    razonSocial: text(emisor, 'RazonSocialEmisor'),
    rnc: text(emisor, 'RNCEmisor'),
    address: text(emisor, 'DireccionEmisor'),
  };
  const named = comprador && {
    razonSocial: optionalText(comprador, 'RazonSocialComprador'),
    rnc: optionalText(comprador, 'RNCComprador'),
    foreignId: optionalText(comprador, 'IdentificadorExtranjero'),
  };
  // An anonymous final consumer's `Comprador` is empty: there is no customer to print.
  const buyer = named && Object.values(named).some(Boolean) ? named : undefined;
  const issuedOn = text(emisor, 'FechaEmision');
  const total = text(totales, 'MontoTotal');
  const signedAt = text(root, 'FechaHoraFirma');
  const code = securityCode(signedXml);

  return {
    typeName: ECF_TYPE_RULES[type].name,
    encf,
    sequenceExpiresOn: optionalText(encabezado, 'FechaVencimientoSecuencia'),
    reference: referencia && {
      ncf: text(referencia, 'NCFModificado'),
      modification: MODIFICATIONS_IN_WORDS[text(referencia, 'CodigoModificacion')]!,
    },
    issuer,
    issuedOn,
    buyer,
    lines: Array.from(root.getElementsByTagName('Item')).map(line),
    totals: {
      taxed: optionalText(totales, 'MontoGravadoTotal'),
      exempt: optionalText(totales, 'MontoExento'),
      itbis: optionalText(totales, 'TotalITBIS'),
      total,
      itbisWithheld: optionalText(totales, 'TotalITBISRetenido'),
      isrWithheld: optionalText(totales, 'TotalISRRetencion'),
    },
    contingencyLegend: contingency ? CONTINGENCY_LEGEND : undefined,
    securityCode: code,
    signedAt,
    timbreUrl: timbreUrl(environment, {
      issuerRnc: issuer.rnc,
      buyerRnc: buyer?.rnc,
      encf,
      issuedOn,
      total,
      signedAt,
      securityCode: code,
      summarized,
    }),
  };
}
