import type {
  IssuedAdjustment,
  IssuedLine,
  LineAdjustment,
  OtherCurrency,
} from '@billingsoft/shared';
import type { Element } from '@xmldom/xmldom';
import Big from 'big.js';

/**
 * The other currency of an e-CF (`OtraMoneda`): how its amounts come from the DOP ones, and how
 * they are read back from a document. Every amount is its own DOP amount divided by the rate and
 * rounded half up to two decimals, field by field, as DGII's test set states them, so a total is
 * not the sum of the converted lines.
 */

export const toOtherCurrency = (dop: Big, rate: string): Big =>
  dop.div(rate).round(2, Big.roundHalfUp);

/** The decimals a decimal string needs, without its trailing zeros. */
const decimalsOf = (value: string) => (value.split('.')[1] ?? '').replace(/0+$/, '').length;

/**
 * `PrecioOtraMoneda`, which DGII allows four decimals: with two when that price converts back to
 * the DOP unit price (to its own decimals, at least the centavo), as a price set in the other
 * currency does; with four otherwise, so that the price times the quantity stays near the line.
 */
export function unitPriceInOtherCurrency(unitPrice: string, rate: string): Big {
  const exact = new Big(unitPrice).div(rate);
  const inCents = exact.round(2, Big.roundHalfUp);
  const decimals = Math.max(2, decimalsOf(unitPrice));
  return inCents.times(rate).round(decimals, Big.roundHalfUp).eq(unitPrice)
    ? inCents
    : exact.round(4, Big.roundHalfUp);
}

/**
 * DGII's decimals for a DOP unit price and for any other DOP amount. The price needs its four: at
 * the centavo, 1,000 units of US$2.49 at 58.5000 (145.665) would come back as US$2,490.09.
 */
const PRICE_DECIMALS = 4;
const AMOUNT_DECIMALS = 2;

const toPesos = (value: string, rate: string, decimals: number): string =>
  new Big(value).times(rate).round(decimals, Big.roundHalfUp).toFixed();

/** The amounts of a line and of a global adjustment that a request writes. */
type PricedLine = Pick<IssuedLine, 'unitPrice' | 'withholding' | 'discount' | 'surcharge'>;
type PricedAdjustment = Pick<IssuedAdjustment, 'mode' | 'value'>;

/** `line` with `price` applied to its unit price and `amount` to its other amounts, not percentages. */
function mapLine<Line extends PricedLine>(
  line: Line,
  price: (value: string) => string,
  amount: (value: string) => string,
): Line {
  const { withholding, discount, surcharge } = line;
  const adjusted = (stated: LineAdjustment | undefined) => stated && mapAdjustment(stated, amount);
  return {
    ...line,
    unitPrice: price(line.unitPrice),
    withholding: withholding && {
      itbis: withholding.itbis && amount(withholding.itbis),
      isr: withholding.isr && amount(withholding.isr),
    },
    discount: adjusted(discount),
    surcharge: adjusted(surcharge),
  };
}

const mapAdjustment = <Adjustment extends PricedAdjustment>(
  adjustment: Adjustment,
  amount: (value: string) => string,
): Adjustment =>
  adjustment.mode === 'percent' ? adjustment : { ...adjustment, value: amount(adjustment.value) };

/** What a request priced in another currency states in DOP, at `rate`. */
export function inPesos<Line extends PricedLine, Adjustment extends PricedAdjustment>(
  { lines, adjustments }: { lines: Line[]; adjustments?: Adjustment[] },
  rate: string,
) {
  const amount = (value: string) => toPesos(value, rate, AMOUNT_DECIMALS);
  return {
    lines: lines.map((line) =>
      mapLine(line, (value) => toPesos(value, rate, PRICE_DECIMALS), amount),
    ),
    adjustments: adjustments?.map((adjustment) => mapAdjustment(adjustment, amount)),
  };
}

/**
 * The reverse, for an issued document: its lines and adjustments in its other currency, or nothing
 * when `inPesos` would not give back every one of its DOP amounts exactly, since a note written
 * from them would then not be for the amounts of the document.
 */
export function pricedInOtherCurrency(
  { lines, adjustments }: { lines: IssuedLine[]; adjustments: IssuedAdjustment[] },
  rate: string,
): { lines: IssuedLine[]; adjustments: IssuedAdjustment[] } | undefined {
  let exact = true;
  const checked = (pesos: string, converted: Big, decimals: number) => {
    const value = converted.toFixed();
    if (!new Big(toPesos(value, rate, decimals)).eq(pesos)) exact = false;
    return value;
  };
  const price = (pesos: string) =>
    checked(pesos, unitPriceInOtherCurrency(pesos, rate), PRICE_DECIMALS);
  const amount = (pesos: string) =>
    checked(pesos, toOtherCurrency(new Big(pesos), rate), AMOUNT_DECIMALS);
  const priced = {
    lines: lines.map((line) => mapLine(line, price, amount)),
    adjustments: adjustments.map((adjustment) => ({
      ...mapAdjustment(adjustment, amount),
      // Only what is stated is sent back: this is the net amount it came to, for reading.
      amount: toOtherCurrency(new Big(adjustment.amount), rate).toFixed(2),
    })),
  };
  return exact ? priced : undefined;
}

const first = (parent: Element, name: string): Element | undefined =>
  parent.getElementsByTagName(name)[0] ?? undefined;
const textOf = (parent: Element, name: string) => first(parent, name)?.textContent ?? undefined;

/**
 * The other currency an e-CF states, or none. BillingSoft's own documents state every amount;
 * another issuer's may not: without a rate and a total there is nothing to show, and lines or
 * adjustments are listed only when all of them are stated.
 */
export function otherCurrencyOf(root: Element): OtherCurrency | undefined {
  const header = first(root, 'OtraMoneda');
  if (!header) return undefined;
  const code = textOf(header, 'TipoMoneda');
  const rate = textOf(header, 'TipoCambio');
  const total = textOf(header, 'MontoTotalOtraMoneda');
  if (code === undefined || rate === undefined || total === undefined) return undefined;

  const lines = Array.from(root.getElementsByTagName('Item')).flatMap((item) => {
    const unitPrice = textOf(item, 'PrecioOtraMoneda');
    const amount = textOf(item, 'MontoItemOtraMoneda');
    if (unitPrice === undefined || amount === undefined) return [];
    const discount = textOf(item, 'DescuentoOtraMoneda');
    const surcharge = textOf(item, 'RecargoOtraMoneda');
    return [{ unitPrice, amount, discount, surcharge }];
  });
  const adjustments = Array.from(root.getElementsByTagName('DescuentoORecargo')).flatMap(
    (adjustment) => {
      const amount = textOf(adjustment, 'MontoDescuentooRecargoOtraMoneda');
      return amount === undefined ? [] : [{ amount }];
    },
  );
  const complete = <T>(found: T[], name: string): T[] =>
    found.length === root.getElementsByTagName(name).length ? found : [];

  return {
    code,
    rate,
    totals: {
      taxed: textOf(header, 'MontoGravadoTotalOtraMoneda'),
      exempt: textOf(header, 'MontoExentoOtraMoneda'),
      itbis: textOf(header, 'TotalITBISOtraMoneda'),
      legalTip: textOf(header, 'MontoImpuestoAdicionalOtraMoneda'),
      total,
    },
    lines: complete(lines, 'Item'),
    adjustments: complete(adjustments, 'DescuentoORecargo'),
  };
}
