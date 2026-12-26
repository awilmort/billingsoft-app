import {
  ECF_TYPE_RULES,
  LEGAL_TIP_CODE,
  LEGAL_TIP_RATE,
  MODIFICATIONS,
  type EcfTypeRules,
} from '@billingsoft/shared';
import { DOMImplementation, type Document, type Element } from '@xmldom/xmldom';
import Big from 'big.js';
import { serializeElement, XML_DECLARATION } from '../dgii/xmlWriter';
import { EcfInvoiceError, parseEcfInvoice, type EcfInvoiceLine } from './ecfInvoice';
import { toOtherCurrency, unitPriceInOtherCurrency } from './otherCurrency';
import { computeTotals, EXEMPT_INDICATOR, ITBIS_RATES } from './totals';

/**
 * Generates the e-CF XML of any of DGII's ten types (implementation plans 2.3, 5.1–5.2) per its
 * "Formato e-CF" v1.0 and XSDs, in their element order, which every type shares. The invoice says
 * which optional fields a document has, and its type's rules (shared/src/ecfTypes.ts) which ones
 * DGII derives from it; nothing here depends on a type number. Unsigned: ecfSigning.ts signs it, appending the
 * signature after `FechaHoraFirma`, as the schemas require.
 */

const SANTO_DOMINGO = 'America/Santo_Domingo';

/** A note crediting a document older than this many days says so (`IndicadorNotaCredito`). */
export const CREDIT_NOTE_DAYS = 30;

export interface GeneratedEcf {
  /** DGII's mandated name: RNC of the issuer + e-NCF, e.g. `101672919E310000000001.xml`. */
  fileName: string;
  xml: string;
}

/** `YYYY-MM-DD` → DGII's `dd-MM-yyyy`. */
export const dgiiDate = (date: string) => date.split('-').reverse().join('-');

/** Calendar days from one `YYYY-MM-DD` date to a later one. */
const daysBetween = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (24 * 60 * 60 * 1000);

/** An instant as DGII's `dd-MM-yyyy HH:mm:ss`, in Dominican time. */
export function dgiiDateTime(instant: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: SANTO_DOMINGO,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`;
}

const amount = (value: Big | undefined) => value?.toFixed(2);
/** A decimal string as an amount: two decimals. */
const amountOf = (value: string | undefined) => value && new Big(value).toFixed(2);

/** A unit price with two decimals, or with as many as it has, up to DGII's four. */
function price(value: string): string {
  const decimals = (value.split('.')[1] ?? '').replace(/0+$/, '').length;
  return new Big(value).toFixed(Math.max(2, decimals));
}

/**
 * Builds elements so that an empty one cannot exist: a leaf without a value and a container
 * without content are left out ("no deberá incluirse tags vacíos", DGII), and a mandatory one
 * that would be empty is an error, not an empty tag.
 */
export function elementBuilder(document: Document) {
  const node = (name: string, ...children: (Element | undefined)[]): Element | undefined => {
    const present = children.filter((child) => child !== undefined);
    if (present.length === 0) return undefined;
    const element = document.createElement(name);
    for (const child of present) element.appendChild(child);
    return element;
  };
  const leaf = (name: string, value: string | number | undefined): Element | undefined => {
    if (value === undefined || value === '') return undefined;
    const element = document.createElement(name);
    element.appendChild(document.createTextNode(String(value)));
    return element;
  };
  /** A section the format demands even when it has nothing to say: written empty, not left out. */
  const always = (name: string, ...children: (Element | undefined)[]): Element =>
    node(name, ...children) ?? document.createElement(name);
  const required = (element: Element | undefined, name: string): Element => {
    if (!element) throw new Error(`${name} is mandatory and cannot be empty`);
    return element;
  };
  return { node, leaf, always, required };
}

/**
 * What a line withholds, as written: on a type that admits withheld ITBIS, an exempt line that
 * withholds states its ITBIS withheld as 0 ("Formato e-CF", note 53).
 */
function withholdingOf(line: EcfInvoiceLine, rules: EcfTypeRules): EcfInvoiceLine['withholding'] {
  if (!line.withholding) return undefined;
  const statesZero = line.tax === 'exempt' && rules.withholding.itbis !== 'forbidden';
  return { ...line.withholding, itbis: line.withholding.itbis ?? (statesZero ? '0' : undefined) };
}

/** The tags of a line's discount and of its surcharge, which mirror each other. */
export const LINE_ADJUSTMENT_TAGS = {
  discount: {
    total: 'DescuentoMonto',
    table: 'TablaSubDescuento',
    entry: 'SubDescuento',
    mode: 'TipoSubDescuento',
    percent: 'SubDescuentoPorcentaje',
    amount: 'MontoSubDescuento',
  },
  surcharge: {
    total: 'RecargoMonto',
    table: 'TablaSubRecargo',
    entry: 'SubRecargo',
    mode: 'TipoSubRecargo',
    percent: 'SubRecargoPorcentaje',
    amount: 'MontoSubRecargo',
  },
} as const;

/** Generates an invoice's e-CF XML, or throws `EcfInvoiceError` naming what is wrong. */
export function generateEcfXml(input: unknown): GeneratedEcf {
  const invoice = parseEcfInvoice(input);
  const rules = ECF_TYPE_RULES[invoice.type];
  const lines = invoice.lines.map((line) => ({ ...line, withholding: withholdingOf(line, rules) }));
  const totals = computeTotals(lines, {
    pricesIncludeTax: invoice.pricesIncludeTax,
    adjustments: invoice.adjustments,
  });
  const { issuer, buyer, payment, reference, currency } = invoice;
  /** A DOP amount as the document states it in its other currency, when it has one. */
  const other = (value: Big | undefined) =>
    currency && value && amount(toOtherCurrency(value, currency.rate));

  const { identifiedFrom } = rules.buyer;
  if (
    identifiedFrom !== undefined &&
    !buyer?.rnc &&
    !buyer?.foreignId &&
    totals.total.gte(identifiedFrom)
  ) {
    throw new EcfInvoiceError([
      {
        path: 'buyer.rnc',
        message: `is required on type ${invoice.type} from DOP ${identifiedFrom.toLocaleString('en-US')}`,
      },
    ]);
  }

  const document = new DOMImplementation().createDocument(null, 'ECF', null);
  const { node, leaf, always, required } = elementBuilder(document);
  const hasTaxedLines = totals.itbisRates.length > 0;
  const rate = (indicator: 1 | 2 | 3) => totals.itbisRates.find((r) => r.indicator === indicator);
  const creditsOldDocument =
    reference && daysBetween(reference.issuedOn, invoice.issuedOn) > CREDIT_NOTE_DAYS;

  // DGII's formula: the tip in DOP first, then at the rate. Its fields admit only more than zero.
  const otherTip = currency && totals.legalTip && toOtherCurrency(totals.legalTip, currency.rate);
  const statedOtherTip = otherTip?.gt(0) ? amount(otherTip) : undefined;
  const otherCurrency =
    currency &&
    node(
      'OtraMoneda',
      leaf('TipoMoneda', currency.code),
      leaf('TipoCambio', new Big(currency.rate).toFixed(4)),
      leaf('MontoGravadoTotalOtraMoneda', other(totals.taxedTotal)),
      leaf('MontoGravado1OtraMoneda', other(rate(1)?.base)),
      leaf('MontoGravado2OtraMoneda', other(rate(2)?.base)),
      leaf('MontoGravado3OtraMoneda', other(rate(3)?.base)),
      leaf('MontoExentoOtraMoneda', other(totals.exemptTotal)),
      leaf('TotalITBISOtraMoneda', other(totals.itbisTotal)),
      leaf('TotalITBIS1OtraMoneda', other(rate(1)?.itbis)),
      leaf('TotalITBIS2OtraMoneda', other(rate(2)?.itbis)),
      leaf('TotalITBIS3OtraMoneda', other(rate(3)?.itbis)),
      leaf('MontoImpuestoAdicionalOtraMoneda', statedOtherTip),
      statedOtherTip
        ? node(
            'ImpuestosAdicionalesOtraMoneda',
            node(
              'ImpuestoAdicionalOtraMoneda',
              leaf('TipoImpuestoOtraMoneda', LEGAL_TIP_CODE),
              leaf('TasaImpuestoAdicionalOtraMoneda', LEGAL_TIP_RATE),
              leaf('OtrosImpuestosAdicionalesOtraMoneda', statedOtherTip),
            ),
          )
        : undefined,
      leaf('MontoTotalOtraMoneda', other(totals.total)),
    );

  const encabezado = required(
    node(
      'Encabezado',
      leaf('Version', '1.0'),
      node(
        'IdDoc',
        leaf('TipoeCF', invoice.type),
        leaf('eNCF', invoice.encf),
        invoice.sequenceExpiresOn
          ? leaf('FechaVencimientoSecuencia', dgiiDate(invoice.sequenceExpiresOn))
          : undefined,
        rules.creditNote ? leaf('IndicadorNotaCredito', creditsOldDocument ? 1 : 0) : undefined,
        // The indicator only applies when a line is taxed.
        rules.pricesIndicator && hasTaxedLines
          ? leaf('IndicadorMontoGravado', invoice.pricesIncludeTax ? 1 : 0)
          : undefined,
        leaf('TipoIngresos', invoice.incomeType),
        leaf('TipoPago', { cash: 1, credit: 2, free: 3 }[payment.type]),
        payment.type === 'credit' ? leaf('FechaLimitePago', dgiiDate(payment.dueOn)) : undefined,
      ),
      node(
        'Emisor',
        leaf('RNCEmisor', issuer.rnc),
        leaf('RazonSocialEmisor', issuer.razonSocial),
        leaf('NombreComercial', issuer.tradeName),
        leaf('DireccionEmisor', issuer.address),
        leaf('CorreoEmisor', issuer.email),
        leaf('FechaEmision', dgiiDate(invoice.issuedOn)),
      ),
      (rules.buyer.sectionAlways ? always : node)(
        'Comprador',
        leaf('RNCComprador', buyer?.rnc),
        leaf('IdentificadorExtranjero', buyer?.foreignId),
        leaf('RazonSocialComprador', buyer?.razonSocial),
        leaf('CorreoComprador', buyer?.email),
        leaf('DireccionComprador', buyer?.address),
      ),
      node(
        'Totales',
        leaf('MontoGravadoTotal', amount(totals.taxedTotal)),
        leaf('MontoGravadoI1', amount(rate(1)?.base)),
        leaf('MontoGravadoI2', amount(rate(2)?.base)),
        leaf('MontoGravadoI3', amount(rate(3)?.base)),
        leaf('MontoExento', amount(totals.exemptTotal)),
        leaf('ITBIS1', rate(1)?.rate),
        leaf('ITBIS2', rate(2)?.rate),
        leaf('ITBIS3', rate(3)?.rate),
        leaf('TotalITBIS', amount(totals.itbisTotal)),
        leaf('TotalITBIS1', amount(rate(1)?.itbis)),
        leaf('TotalITBIS2', amount(rate(2)?.itbis)),
        leaf('TotalITBIS3', amount(rate(3)?.itbis)),
        leaf('MontoImpuestoAdicional', amount(totals.legalTip)),
        totals.legalTip
          ? node(
              'ImpuestosAdicionales',
              node(
                'ImpuestoAdicional',
                leaf('TipoImpuesto', LEGAL_TIP_CODE),
                leaf('TasaImpuestoAdicional', LEGAL_TIP_RATE),
                leaf('OtrosImpuestosAdicionales', amount(totals.legalTip)),
              ),
            )
          : undefined,
        leaf('MontoTotal', amount(totals.total)),
        leaf('TotalITBISRetenido', amount(totals.itbisWithheld)),
        leaf('TotalISRRetencion', amount(totals.isrWithheld)),
      ),
      otherCurrency,
    ),
    'Encabezado',
  );

  /**
   * A line's discount or surcharge: its total (`DescuentoMonto`) and the table that distributes it
   * (`TablaSubDescuento`, "Condicional a que exista descuento en el ítem"), with the one entry the
   * caller stated: a percentage or an amount, and the amount it comes to.
   */
  const lineAdjustment = (
    kind: 'discount' | 'surcharge',
    stated: EcfInvoiceLine['discount'],
    total: Big | undefined,
  ) => {
    const tags = LINE_ADJUSTMENT_TAGS[kind];
    if (!stated || !total) return [];
    return [
      leaf(tags.total, amount(total)),
      node(
        tags.table,
        node(
          tags.entry,
          leaf(tags.mode, stated.mode === 'percent' ? '%' : '$'),
          stated.mode === 'percent'
            ? leaf(tags.percent, new Big(stated.value).toFixed(2))
            : undefined,
          leaf(tags.amount, amount(total)),
        ),
      ),
    ];
  };

  const items = lines.map((line, index) =>
    node(
      'Item',
      leaf('NumeroLinea', index + 1),
      leaf(
        'IndicadorFacturacion',
        line.tax === 'exempt' ? EXEMPT_INDICATOR : ITBIS_RATES[line.tax].indicator,
      ),
      line.withholding &&
        node(
          'Retencion',
          // 1: as withholding agent ("R"); DGII's other value, perception, is not in force.
          leaf('IndicadorAgenteRetencionoPercepcion', 1),
          leaf('MontoITBISRetenido', amountOf(line.withholding.itbis)),
          leaf('MontoISRRetenido', amountOf(line.withholding.isr)),
        ),
      leaf('NombreItem', line.name),
      leaf('IndicadorBienoServicio', line.kind === 'good' ? 1 : 2),
      leaf('DescripcionItem', line.description),
      leaf('CantidadItem', new Big(line.quantity).toFixed(2)),
      leaf('PrecioUnitarioItem', price(line.unitPrice)),
      ...lineAdjustment('discount', line.discount, totals.lines[index]!.discount),
      ...lineAdjustment('surcharge', line.surcharge, totals.lines[index]!.surcharge),
      line.legalTip
        ? node(
            'TablaImpuestoAdicional',
            node('ImpuestoAdicional', leaf('TipoImpuesto', LEGAL_TIP_CODE)),
          )
        : undefined,
      currency &&
        node(
          'OtraMonedaDetalle',
          leaf(
            'PrecioOtraMoneda',
            price(unitPriceInOtherCurrency(line.unitPrice, currency.rate).toFixed()),
          ),
          leaf('DescuentoOtraMoneda', other(totals.lines[index]!.discount)),
          leaf('RecargoOtraMoneda', other(totals.lines[index]!.surcharge)),
          leaf('MontoItemOtraMoneda', other(totals.lines[index]!.amount)),
        ),
      leaf('MontoItem', amount(totals.lines[index]!.amount)),
    ),
  );

  const root = document.documentElement!;
  root.appendChild(encabezado);
  root.appendChild(required(node('DetallesItems', ...items), 'DetallesItems'));
  if (totals.adjustments.length > 0) {
    root.appendChild(
      required(
        node(
          'DescuentosORecargos',
          ...totals.adjustments.map((adjustment, index) =>
            node(
              'DescuentoORecargo',
              leaf('NumeroLinea', index + 1),
              leaf('TipoAjuste', adjustment.kind === 'discount' ? 'D' : 'R'),
              leaf('DescripcionDescuentooRecargo', adjustment.description),
              leaf('TipoValor', adjustment.mode === 'percent' ? '%' : '$'),
              adjustment.mode === 'percent'
                ? leaf('ValorDescuentooRecargo', new Big(adjustment.value).toFixed(2))
                : undefined,
              leaf('MontoDescuentooRecargo', amount(adjustment.amount)),
              leaf('MontoDescuentooRecargoOtraMoneda', other(adjustment.amount)),
              leaf('IndicadorFacturacionDescuentooRecargo', adjustment.indicator),
            ),
          ),
        ),
        'DescuentosORecargos',
      ),
    );
  }
  if (reference) {
    root.appendChild(
      required(
        node(
          'InformacionReferencia',
          leaf('NCFModificado', reference.ncf),
          leaf('RNCOtroContribuyente', reference.otherTaxpayerRnc),
          leaf('FechaNCFModificado', dgiiDate(reference.issuedOn)),
          leaf('CodigoModificacion', MODIFICATIONS[reference.modification]),
          leaf('RazonModificacion', reference.reason),
        ),
        'InformacionReferencia',
      ),
    );
  }
  root.appendChild(
    required(leaf('FechaHoraFirma', dgiiDateTime(invoice.signedAt)), 'FechaHoraFirma'),
  );

  return {
    fileName: `${issuer.rnc}${invoice.encf}.xml`,
    xml: XML_DECLARATION + serializeElement(root),
  };
}
