import {
  INCOME_TYPES,
  type ApiDocumentRequest,
  type IncomeType,
  type IssuedLine,
  type LineTax,
} from '@billingsoft/shared';
import { DOMParser, type Element } from '@xmldom/xmldom';
import { z } from 'zod';
import { EXEMPT_INDICATOR, ITBIS_RATES } from '../ecf/totals';

/**
 * What a note on an issued document starts from (implementation plan 8.1): the document's income
 * type and lines, read from its signed XML, in the terms of the API's contracts. Read, never kept
 * apart, so it cannot say anything the signed document does not.
 */
export interface IssuedContent {
  incomeType?: IncomeType;
  lines: IssuedLine[];
}

/** Each line tax, by its `IndicadorFacturacion`. */
const TAX_BY_INDICATOR = new Map<string, LineTax>([
  ...Object.entries(ITBIS_RATES).map(
    ([tax, { indicator }]) => [String(indicator), tax as LineTax] as const,
  ),
  [String(EXEMPT_INDICATOR), 'exempt'],
]);

const childText = (parent: Element, name: string): string | undefined =>
  parent.getElementsByTagName(name)[0]?.textContent ?? undefined;

function required(parent: Element, name: string): string {
  const value = childText(parent, name);
  if (value === undefined) throw new Error(`The signed document has an Item without ${name}`);
  return value;
}

function lineOf(item: Element): IssuedLine {
  const indicator = required(item, 'IndicadorFacturacion');
  const tax = TAX_BY_INDICATOR.get(indicator);
  if (!tax) throw new Error(`The signed document has an unknown IndicadorFacturacion ${indicator}`);
  const retencion = item.getElementsByTagName('Retencion')[0];
  return {
    name: required(item, 'NombreItem'),
    kind: required(item, 'IndicadorBienoServicio') === '1' ? 'good' : 'service',
    quantity: required(item, 'CantidadItem'),
    unitPrice: required(item, 'PrecioUnitarioItem'),
    tax,
    ...(retencion && {
      withholding: {
        itbis: childText(retencion, 'MontoITBISRetenido'),
        isr: childText(retencion, 'MontoISRRetenido'),
      },
    }),
  };
}

const rootOf = (signedXml: string) =>
  new DOMParser().parseFromString(signedXml, 'text/xml').documentElement;

/** The income type and lines `signedXml` states. */
export function issuedContent(signedXml: string): IssuedContent {
  const root = rootOf(signedXml);
  const items = root?.getElementsByTagName('DetallesItems')[0];
  if (!root || !items) throw new Error('The signed document has no DetallesItems');
  const incomeType = childText(root, 'TipoIngresos');
  return {
    incomeType: incomeType === undefined ? undefined : z.enum(INCOME_TYPES).parse(incomeType),
    lines: Array.from(items.getElementsByTagName('Item')).map(lineOf),
  };
}

/**
 * The buyer `signedXml` names (`Comprador`), in the terms of the API's contracts; none when it
 * names no one, as an anonymous consumer invoice does.
 */
export function issuedBuyer(signedXml: string): ApiDocumentRequest['buyer'] {
  const comprador = rootOf(signedXml)?.getElementsByTagName('Comprador')[0];
  const name = comprador && childText(comprador, 'RazonSocialComprador');
  if (!comprador || name === undefined) return undefined;
  return {
    name,
    rnc: childText(comprador, 'RNCComprador'),
    foreignId: childText(comprador, 'IdentificadorExtranjero'),
    email: childText(comprador, 'CorreoComprador'),
    address: childText(comprador, 'DireccionComprador'),
  };
}
