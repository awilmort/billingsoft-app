import Big from 'big.js';
import {
  LEGAL_TIP_RATE,
  type AdjustmentKind,
  type AdjustmentMode,
  type LineTax,
} from '@billingsoft/shared';
import type { EcfInvoiceLine } from './ecfInvoice';

/**
 * e-CF amounts, as DGII's "Formato e-CF" (Totales) and "Informe Técnico e-CF" (§13, rounding; §15,
 * additional taxes) define them. Decimal arithmetic throughout (big.js); every amount is rounded
 * half-up to two decimals ("750.5276 ≈ 750.53"), where DGII rounds.
 */

/** DGII's `IndicadorFacturacion` and rate for each ITBIS-taxed category. */
export const ITBIS_RATES = {
  itbis18: { indicator: 1, rate: 18 },
  itbis16: { indicator: 2, rate: 16 },
  itbis0: { indicator: 3, rate: 0 },
} as const satisfies Partial<Record<LineTax, { indicator: number; rate: number }>>;

export const EXEMPT_INDICATOR = 4;

/** The `IndicadorFacturacion` of a category, which a discount or surcharge names too. */
export const indicatorOf = (tax: LineTax): 1 | 2 | 3 | 4 =>
  tax === 'exempt' ? EXEMPT_INDICATOR : ITBIS_RATES[tax].indicator;

const round2 = (value: Big) => value.round(2, Big.roundHalfUp);

/** The base and ITBIS of one rate: `MontoGravadoI{n}`, `ITBIS{n}` and `TotalITBIS{n}`. */
export interface ItbisRateTotal {
  indicator: 1 | 2 | 3;
  rate: 18 | 16 | 0;
  base: Big;
  itbis: Big;
}

/** A global discount or surcharge, as its caller states it. */
export interface Adjustment {
  kind: AdjustmentKind;
  description: string;
  /** The tax category of the lines it affects. */
  tax: LineTax;
  mode: AdjustmentMode;
  /** A percentage, or an amount in the document's price terms (with ITBIS if its prices have it). */
  value: string;
}

/** The discount or surcharge of one line, as its caller states it. */
export interface LineAdjustment {
  mode: AdjustmentMode;
  /** A percentage of the line's amount, or an amount in the document's price terms. */
  value: string;
}

/** What `MontoDescuentooRecargo` says of an adjustment: its amount, net of ITBIS. */
export interface AdjustmentTotal extends Adjustment {
  indicator: 1 | 2 | 3 | 4;
  amount: Big;
}

/** What one line comes to, in the document's price terms (with ITBIS when its prices have it). */
export interface LineTotal {
  /** Quantity × unit price. */
  gross: Big;
  /** `DescuentoMonto`, when the line has a discount. */
  discount?: Big;
  /** `RecargoMonto`, when the line has a surcharge. */
  surcharge?: Big;
  /** `MontoItem`: the gross, less the discount, plus the surcharge. */
  amount: Big;
}

export interface EcfTotals {
  /** Each line, in order. */
  lines: LineTotal[];
  /** Only the rates some line uses, by indicator. */
  itbisRates: ItbisRateTotal[];
  /** The global discounts and surcharges, in the order given. */
  adjustments: AdjustmentTotal[];
  /** `MontoGravadoTotal`, when any line is taxed. */
  taxedTotal?: Big;
  /** `MontoExento`, when any line is exempt. */
  exemptTotal?: Big;
  /** `TotalITBIS`, when any line is taxed. */
  itbisTotal?: Big;
  /** The legal tip (`OtrosImpuestosAdicionales` of additional tax 001), when a line carries it. */
  legalTip?: Big;
  /** `MontoTotal`. */
  total: Big;
  /** `TotalITBISRetenido`, when any line states withheld ITBIS. */
  itbisWithheld?: Big;
  /** `TotalISRRetencion`, when any line states withheld income tax. */
  isrWithheld?: Big;
}

const sum = (values: Big[]) => values.reduce((total, value) => total.plus(value), new Big(0));

export interface TotalsOptions {
  /** The prices include ITBIS (`IndicadorMontoGravado` 1). */
  pricesIncludeTax?: boolean;
  adjustments?: readonly Adjustment[];
}

/** What an adjustment adds to a base: a surcharge its amount, a discount minus it. */
const signed = ({ kind, amount }: AdjustmentTotal) => (kind === 'discount' ? amount.neg() : amount);

/**
 * The amounts of an invoice, in this order (the API guide publishes it as "How BillingSoft
 * computes amounts", backend/src/modules/api/guide.ts):
 * a line's amount is its quantity × unit price, less its own discount and plus its own surcharge
 * (`MontoItem`; a percentage is of the line's amount before them). ITBIS is computed per rate on
 * the sum of that rate's lines (`TotalITBIS1 = MontoGravadoI1 × 18%`), not per line, which is how
 * DGII checks it. A rate's base is its lines' amounts (taken out of their ITBIS when prices include
 * it), less the global discounts and plus the global surcharges that name it. The legal tip is 10%
 * of the tipped lines' amounts, net of ITBIS, less the share of the global discounts (and plus that
 * of the surcharges) that falls on them; it is not part of the ITBIS base, and is part of the
 * total. Withholding does not change the total: it is part of it, paid to DGII by the withholding
 * agent instead.
 */
export function computeTotals(
  lines: readonly Pick<
    EcfInvoiceLine,
    'quantity' | 'unitPrice' | 'tax' | 'withholding' | 'legalTip' | 'discount' | 'surcharge'
  >[],
  { pricesIncludeTax = false, adjustments = [] }: TotalsOptions = {},
): EcfTotals {
  const lineTotals = lines.map((line): LineTotal => {
    const gross = round2(new Big(line.quantity).times(line.unitPrice));
    const amountOf = (adjustment: LineAdjustment | undefined) =>
      adjustment &&
      round2(
        adjustment.mode === 'percent'
          ? gross.times(adjustment.value).div(100)
          : new Big(adjustment.value),
      );
    const discount = amountOf(line.discount);
    const surcharge = amountOf(line.surcharge);
    return { gross, discount, surcharge, amount: gross.minus(discount ?? 0).plus(surcharge ?? 0) };
  });
  const lineAmounts = lineTotals.map(({ amount }) => amount);
  const amountsTaxedAs = (tax: LineTax) =>
    lineAmounts.filter((_, index) => lines[index]!.tax === tax);
  /** `amount` without the ITBIS it includes, when prices include it. */
  const netOf = (amount: Big, tax: LineTax) =>
    pricesIncludeTax && tax !== 'exempt'
      ? amount.div(new Big(1).plus(new Big(ITBIS_RATES[tax].rate).div(100)))
      : amount;
  /** What a category's lines come to, net of ITBIS, before discounts and surcharges. */
  const netOfCategory = (tax: LineTax) => round2(netOf(sum(amountsTaxedAs(tax)), tax));

  const adjustmentTotals: AdjustmentTotal[] = adjustments.map((adjustment) => ({
    ...adjustment,
    indicator: indicatorOf(adjustment.tax),
    amount: round2(
      adjustment.mode === 'percent'
        ? netOfCategory(adjustment.tax).times(adjustment.value).div(100)
        : netOf(new Big(adjustment.value), adjustment.tax),
    ),
  }));
  /** What the adjustments of `tax` add to its base. */
  const adjustedBy = (tax: LineTax) =>
    sum(adjustmentTotals.filter((adjustment) => adjustment.tax === tax).map(signed));

  const itbisRates = (Object.keys(ITBIS_RATES) as (keyof typeof ITBIS_RATES)[]).flatMap((tax) => {
    if (amountsTaxedAs(tax).length === 0) return [];
    const { indicator, rate } = ITBIS_RATES[tax];
    const base = netOfCategory(tax).plus(adjustedBy(tax));
    return [{ indicator, rate, base, itbis: round2(base.times(rate).div(100)) }];
  });
  const exemptTotal =
    amountsTaxedAs('exempt').length > 0
      ? netOfCategory('exempt').plus(adjustedBy('exempt'))
      : undefined;

  const taxedTotal = itbisRates.length > 0 ? sum(itbisRates.map((r) => r.base)) : undefined;
  const itbisTotal = itbisRates.length > 0 ? sum(itbisRates.map((r) => r.itbis)) : undefined;

  const tipped = lines.flatMap((line, index) => (line.legalTip ? [index] : []));
  let legalTip: Big | undefined;
  if (tipped.length > 0) {
    const items = sum(lineAmounts);
    const share = items.eq(0) ? new Big(0) : sum(tipped.map((i) => lineAmounts[i]!)).div(items);
    const base = sum(tipped.map((i) => netOf(lineAmounts[i]!, lines[i]!.tax)));
    legalTip = round2(
      base
        .plus(sum(adjustmentTotals.map(signed)).times(share))
        .times(LEGAL_TIP_RATE)
        .div(100),
    );
  }

  /** The sum of what lines withhold of `tax`, when any line states it. */
  const withheld = (tax: 'itbis' | 'isr') => {
    const amounts = lines.flatMap((line) => line.withholding?.[tax] ?? []);
    return amounts.length > 0 ? sum(amounts.map((amount) => new Big(amount))) : undefined;
  };
  return {
    lines: lineTotals,
    itbisRates,
    adjustments: adjustmentTotals,
    taxedTotal,
    exemptTotal,
    itbisTotal,
    legalTip,
    total: sum(
      [taxedTotal, exemptTotal, itbisTotal, legalTip].filter((value) => value !== undefined),
    ),
    itbisWithheld: withheld('itbis'),
    isrWithheld: withheld('isr'),
  };
}
