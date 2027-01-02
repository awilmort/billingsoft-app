import type { BillingTax, Quote } from '@billingsoft/shared';
import { chargeTotals } from '../billing/chargeMath';

/**
 * What a card payment for `product` (a net amount, before ITBIS) comes to: the invoice is made of
 * its line, and its total is exactly what is charged to the card.
 */
export function cardQuote(product: Quote['lines'][number], tax: BillingTax): Quote {
  return { lines: [product], ...chargeTotals([product.amount], tax) };
}
