import {
  INCOME_TYPES,
  LEGAL_TIP_CODE,
  type ApiDocumentRequest,
  type AdjustmentKind,
  type DocumentAmounts,
  type DocumentTotals,
  type IncomeType,
  type IssuedAdjustment,
  type IssuedLine,
  type LineTax,
  type OtherCurrency,
} from '@billingsoft/shared';
import { DOMParser, type Element } from '@xmldom/xmldom';
import Big from 'big.js';
import { z } from 'zod';
import { LINE_ADJUSTMENT_TAGS } from '../ecf/ecfXml';
import { otherCurrencyOf } from '../ecf/otherCurrency';
import { EXEMPT_INDICATOR, ITBIS_RATES } from '../ecf/totals';

/**
 * What a note on an issued document starts from (implementation plan 8.1): the document's income
 * type and lines, read from its signed XML, in the terms of the API's contracts. Read, never kept
 * apart, so it cannot say anything the signed document does not.
 */
export interface IssuedContent {
  incomeType?: IncomeType;
  /** The prices of its lines include ITBIS (`IndicadorMontoGravado` 1). */
  pricesIncludeTax: boolean;
  lines: IssuedLine[];
  adjustments: IssuedAdjustment[];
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

/**
 * A line's discount or surcharge as it was stated: a percentage as written, an amount in the
 * document's price terms (`DescuentoMonto`, which is written in them).
 */
function lineAdjustmentOf(item: Element, kind: AdjustmentKind): IssuedLine['discount'] {
  const tags = LINE_ADJUSTMENT_TAGS[kind];
  const total = childText(item, tags.total);
  if (total === undefined) return undefined;
  const percent = childText(item, tags.percent);
  return percent === undefined
    ? { mode: 'amount', value: total }
    : { mode: 'percent', value: percent };
}

function lineOf(item: Element): IssuedLine {
  const indicator = required(item, 'IndicadorFacturacion');
  const tax = TAX_BY_INDICATOR.get(indicator);
  if (!tax) throw new Error(`The signed document has an unknown IndicadorFacturacion ${indicator}`);
  const retencion = item.getElementsByTagName('Retencion')[0];
  const chargesLegalTip = Array.from(item.getElementsByTagName('TipoImpuesto')).some(
    (code) => code.textContent === LEGAL_TIP_CODE,
  );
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
    ...(chargesLegalTip && { legalTip: true }),
    discount: lineAdjustmentOf(item, 'discount'),
    surcharge: lineAdjustmentOf(item, 'surcharge'),
  };
}

/**
 * A discount or surcharge as it was stated: a percentage as written, an amount in the document's
 * price terms, so with ITBIS when its prices include it (it is written net).
 */
function adjustmentOf(adjustment: Element, pricesIncludeTax: boolean): IssuedAdjustment {
  const indicator = required(adjustment, 'IndicadorFacturacionDescuentooRecargo');
  const tax = TAX_BY_INDICATOR.get(indicator);
  if (!tax) throw new Error(`The signed document has an unknown IndicadorFacturacion ${indicator}`);
  const mode = required(adjustment, 'TipoValor') === '%' ? 'percent' : 'amount';
  const amount = required(adjustment, 'MontoDescuentooRecargo');
  const includesItbis = pricesIncludeTax && tax !== 'exempt';
  const stated =
    mode === 'percent'
      ? required(adjustment, 'ValorDescuentooRecargo')
      : includesItbis
        ? new Big(amount).times(new Big(1).plus(new Big(ITBIS_RATES[tax].rate).div(100))).toFixed(2)
        : amount;
  return {
    kind: required(adjustment, 'TipoAjuste') === 'D' ? 'discount' : 'surcharge',
    description: required(adjustment, 'DescripcionDescuentooRecargo'),
    tax,
    mode,
    value: stated,
    amount,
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
  const pricesIncludeTax = childText(root, 'IndicadorMontoGravado') === '1';
  return {
    incomeType: incomeType === undefined ? undefined : z.enum(INCOME_TYPES).parse(incomeType),
    pricesIncludeTax,
    lines: Array.from(items.getElementsByTagName('Item')).map(lineOf),
    adjustments: Array.from(root.getElementsByTagName('DescuentoORecargo')).map((adjustment) =>
      adjustmentOf(adjustment, pricesIncludeTax),
    ),
  };
}

/**
 * The amounts `signedXml` states besides its totals: what each line comes to (`MontoItem`) with its
 * discount and surcharge, and each global adjustment's amount, net of ITBIS. The same shape a
 * preview answers.
 */
export function issuedAmounts(signedXml: string): DocumentAmounts {
  const root = rootOf(signedXml);
  if (!root) throw new Error('The signed document has no content');
  const pricesIncludeTax = childText(root, 'IndicadorMontoGravado') === '1';
  return {
    lines: Array.from(root.getElementsByTagName('Item')).map((item) => ({
      amount: required(item, 'MontoItem'),
      discount: childText(item, LINE_ADJUSTMENT_TAGS.discount.total),
      surcharge: childText(item, LINE_ADJUSTMENT_TAGS.surcharge.total),
    })),
    adjustments: Array.from(root.getElementsByTagName('DescuentoORecargo')).map((element) => {
      const { kind, description, tax, amount } = adjustmentOf(element, pricesIncludeTax);
      return { kind, description, tax, amount };
    }),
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

/** The amounts `signedXml` states in another currency, when it states one. */
export function issuedOtherCurrency(signedXml: string): OtherCurrency | undefined {
  const root = rootOf(signedXml);
  return root ? otherCurrencyOf(root) : undefined;
}

/** What `signedXml` comes to (`Totales`); what a document does not have is left out. */
export function issuedTotals(signedXml: string): DocumentTotals {
  const totales = rootOf(signedXml)?.getElementsByTagName('Totales')[0];
  const total = totales && childText(totales, 'MontoTotal');
  if (!totales || total === undefined) throw new Error('The signed document has no Totales');
  return {
    taxed: childText(totales, 'MontoGravadoTotal'),
    exempt: childText(totales, 'MontoExento'),
    itbis: childText(totales, 'TotalITBIS'),
    legalTip: childText(totales, 'MontoImpuestoAdicional'),
    total,
  };
}
