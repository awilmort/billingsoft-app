import Big from 'big.js';
import type { LineTax } from '@billingsoft/shared';
import type { EcfInvoiceLine } from './ecfInvoice';

/**
 * e-CF amounts, as DGII's "Formato e-CF" (Totales) and "Informe Técnico e-CF" (§13, rounding)
 * define them. Decimal arithmetic throughout (big.js); every amount is rounded half-up to two
 * decimals ("750.5276 ≈ 750.53"), where DGII rounds.
 */

/** DGII's `IndicadorFacturacion` and rate for each ITBIS-taxed category. */
export const ITBIS_RATES = {
  itbis18: { indicator: 1, rate: 18 },
  itbis16: { indicator: 2, rate: 16 },
  itbis0: { indicator: 3, rate: 0 },
} as const satisfies Partial<Record<LineTax, { indicator: number; rate: number }>>;

export const EXEMPT_INDICATOR = 4;

const round2 = (value: Big) => value.round(2, Big.roundHalfUp);

/** The base and ITBIS of one rate: `MontoGravadoI{n}`, `ITBIS{n}` and `TotalITBIS{n}`. */
export interface ItbisRateTotal {
  indicator: 1 | 2 | 3;
  rate: 18 | 16 | 0;
  base: Big;
  itbis: Big;
}

export interface EcfTotals {
  /** `MontoItem` of each line, in order: quantity × unit price. */
  lineAmounts: Big[];
  /** Only the rates some line uses, by indicator. */
  itbisRates: ItbisRateTotal[];
  /** `MontoGravadoTotal`, when any line is taxed. */
  taxedTotal?: Big;
  /** `MontoExento`, when any line is exempt. */
  exemptTotal?: Big;
  /** `TotalITBIS`, when any line is taxed. */
  itbisTotal?: Big;
  /** `MontoTotal`. */
  total: Big;
  /** `TotalITBISRetenido`, when any line states withheld ITBIS. */
  itbisWithheld?: Big;
  /** `TotalISRRetencion`, when any line states withheld income tax. */
  isrWithheld?: Big;
}

const sum = (values: Big[]) => values.reduce((total, value) => total.plus(value), new Big(0));

/**
 * The amounts of an invoice. ITBIS is computed per rate on the sum of that rate's lines
 * (`TotalITBIS1 = MontoGravadoI1 × 18%`), not per line, which is how DGII checks it. Withholding
 * does not change the total: it is part of it, paid to DGII by the withholding agent instead.
 */
export function computeTotals(
  lines: readonly Pick<EcfInvoiceLine, 'quantity' | 'unitPrice' | 'tax' | 'withholding'>[],
): EcfTotals {
  const lineAmounts = lines.map((line) => round2(new Big(line.quantity).times(line.unitPrice)));
  const amountsTaxedAs = (tax: LineTax) =>
    lineAmounts.filter((_, index) => lines[index]!.tax === tax);

  const itbisRates = (Object.keys(ITBIS_RATES) as (keyof typeof ITBIS_RATES)[]).flatMap((tax) => {
    const amounts = amountsTaxedAs(tax);
    if (amounts.length === 0) return [];
    const { indicator, rate } = ITBIS_RATES[tax];
    const base = sum(amounts);
    return [{ indicator, rate, base, itbis: round2(base.times(rate).div(100)) }];
  });
  const exemptAmounts = amountsTaxedAs('exempt');

  const taxedTotal = itbisRates.length > 0 ? sum(itbisRates.map((r) => r.base)) : undefined;
  const itbisTotal = itbisRates.length > 0 ? sum(itbisRates.map((r) => r.itbis)) : undefined;
  const exemptTotal = exemptAmounts.length > 0 ? sum(exemptAmounts) : undefined;
  /** The sum of what lines withhold of `tax`, when any line states it. */
  const withheld = (tax: 'itbis' | 'isr') => {
    const amounts = lines.flatMap((line) => line.withholding?.[tax] ?? []);
    return amounts.length > 0 ? sum(amounts.map((amount) => new Big(amount))) : undefined;
  };
  return {
    lineAmounts,
    itbisRates,
    taxedTotal,
    exemptTotal,
    itbisTotal,
    total: sum([taxedTotal, exemptTotal, itbisTotal].filter((value) => value !== undefined)),
    itbisWithheld: withheld('itbis'),
    isrWithheld: withheld('isr'),
  };
}
