import { type BillingTax, type Quote } from '@billingsoft/shared';
import { chargeTotals, fromCents, taxRateOf, toCents } from '../billing/chargeMath';

/** What the card processor keeps of a payment, which the customer pays: a share and a fixed peso amount. */
export interface CardFee {
  percent: number;
  fixed: number;
}

export const CARD_FEE_DESCRIPTION = 'Cargo por procesamiento de pago con tarjeta';

/**
 * What a card payment for `product` (a net amount, before ITBIS) comes to once the customer pays
 * the processor's fee, so that BillingSoft keeps exactly the product's price.
 *
 * The fee is a line of the same invoice and carries the invoice's ITBIS, so the processor takes its
 * share of the whole total, ITBIS included. Solving for the fee line `F` that makes what is left of
 * the total, after the processor's cut, equal the product's price with its ITBIS:
 *
 *   total = (P + F) × (1 + r)             r: the ITBIS rate, P: the product's price
 *   cut   = p × total + f                 p: the processor's share, f: its fixed amount
 *   F × (1 + r) − cut  =  0  ⇒  F = (p × P × (1 + r) + f) / (1 − p × (1 + r))
 *
 * `F` is rounded up to the centavo, so BillingSoft is never a centavo short. The invoice is made
 * of these lines, and its total is exactly what is charged to the card.
 */
export function cardQuote(
  product: { kind: 'plan' | 'pack'; description: string; amount: number },
  tax: BillingTax,
  fee: CardFee,
): Quote {
  const price = toCents(product.amount);
  const factor = (fee.percent / 100) * (1 + taxRateOf(tax) / 100);
  const raw = (factor * price + toCents(fee.fixed)) / (1 - factor);
  const feeCents = fee.percent === 0 && fee.fixed === 0 ? 0 : Math.ceil(raw - 1e-9);

  const lines: Quote['lines'] = [
    { kind: product.kind, description: product.description, amount: fromCents(price) },
    ...(feeCents > 0
      ? [{ kind: 'fee' as const, description: CARD_FEE_DESCRIPTION, amount: fromCents(feeCents) }]
      : []),
  ];
  return {
    lines,
    ...chargeTotals(
      lines.map((line) => line.amount),
      tax,
    ),
  };
}
