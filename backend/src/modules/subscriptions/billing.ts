import {
  overageAmountOf,
  overageUnitPriceOf,
  PARTNER_CUSTOMER_DISCOUNT,
  planChargeOf,
  pricedPlanOf,
  termsOf,
  type DgiiEnvironment,
  type MonthlyPrices,
} from '@billingsoft/shared';
import { dominicanDate } from '../../lib/dominicanTime';
import type { OrganizationAttributes } from '../organizations/organization.model';
import { planDiscountOf } from '../organizations/planDiscount';

/**
 * Only documents issued to DGII's production environment are transactions. The test environment
 * and the certification environment have no legal value: they exist for an Organization to try
 * BillingSoft and to prove to DGII that it can issue e-CF, which it must do before it may issue
 * for real. So they cost nothing against a plan's transactions and are never charged as extra
 * ones. Stated as what counts, so an environment added later does not count until it is chosen.
 */
export const COUNTED_ENVIRONMENTS: readonly DgiiEnvironment[] = ['ecf'];

/**
 * The documents (of one Organization, or of several selected by the caller) that count as
 * transactions in `period`: those issued in it, by their issue date in Dominican time, to an
 * environment that counts. Received documents are another collection and never count.
 */
export const transactionsFilter = (period: { start: Date; end: Date }) => ({
  issuedOn: { $gte: dominicanDate(period.start), $lt: dominicanDate(period.end) },
  environment: { $in: [...COUNTED_ENVIRONMENTS] },
});

/**
 * What an Organization's plan comes to once it has issued `used` transactions in a month: the
 * discount on its price (an operator's, or a partner's customer's wholesale one), what one billing
 * period costs, and the transactions beyond those the plan includes with their cost. Only a custom
 * plan has no terms: nothing is included, charged or extra. The price is the one it contracted
 * (`Organization.contract`), or the price list's (`listPrices`) when it predates contracts.
 */
export function billingOf(
  organization: Pick<
    OrganizationAttributes,
    'plan' | 'billingInterval' | 'discount' | 'partnerId' | 'contract'
  >,
  used: number,
  listPrices: MonthlyPrices,
) {
  const discount = organization.partnerId
    ? PARTNER_CUSTOMER_DISCOUNT
    : planDiscountOf(organization);
  const priced = pricedPlanOf(organization.plan);
  const monthlyPrice = priced && (organization.contract?.monthlyPrice ?? listPrices[priced]);
  const terms = termsOf(organization.plan);
  const extra = terms ? Math.max(0, used - terms.transactions) : 0;
  return {
    discount,
    terms,
    extra,
    monthlyPrice,
    charge: priced
      ? planChargeOf(priced, organization.billingInterval, discount, monthlyPrice)
      : null,
    overageUnitPrice: priced ? overageUnitPriceOf(priced, monthlyPrice) : null,
    overageAmount: priced ? overageAmountOf(priced, extra, monthlyPrice) : null,
  };
}
