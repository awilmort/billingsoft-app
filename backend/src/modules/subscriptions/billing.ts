import {
  customAllowanceOf,
  overageAmountFor,
  overageUnitPriceFor,
  PARTNER_CUSTOMER_DISCOUNT,
  planAllowanceOf,
  planChargeFor,
  pricedPlanOf,
  termsOf,
  type Allowance,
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
 * environment that counts, and not on a free trial (`trialDocumentsFilter`). Received documents are
 * another collection and never count.
 */
export const transactionsFilter = (period: { start: Date; end: Date }) => ({
  issuedOn: { $gte: dominicanDate(period.start), $lt: dominicanDate(period.end) },
  environment: { $in: [...COUNTED_ENVIRONMENTS] },
  trial: { $ne: true },
});

/**
 * The production documents issued on a free trial (marked `trial` when they were issued). They are
 * not transactions of any plan: only the trial's own limits count them, whenever they were issued.
 */
export const trialDocumentsFilter = () => ({
  environment: { $in: [...COUNTED_ENVIRONMENTS] },
  trial: true,
});

/**
 * Whether the plan costs nothing once the Organization's discount is taken off (a 100% discount,
 * or an amount as large as the price): there is nothing to charge it, so nothing to pay.
 */
export const isFreePlan = (
  organization: Parameters<typeof billingOf>[0],
  listPrices: MonthlyPrices,
): boolean => {
  const charge = billingOf(organization, 0, listPrices).charge;
  return !!charge && charge.total <= 0;
};

/** What a payment is refused with when the plan costs nothing: the page does not offer one. */
export const FREE_PLAN_MESSAGE = 'Su plan no tiene costo: no hay nada que pagar.';

/**
 * The price an Organization contracted, when it pays for the plan and interval it already has: that
 * is what it is charged, whatever the price list says now. Another plan or interval is a new
 * contract, at the price list's price.
 */
export const contractFor = (
  organization: Pick<OrganizationAttributes, 'plan' | 'billingInterval' | 'contract'>,
  plan: string,
  billingInterval: string,
) =>
  plan === organization.plan && billingInterval === organization.billingInterval
    ? organization.contract
    : undefined;

/**
 * What an Organization's plan comes to once it has issued `used` transactions in a month: the
 * discount on its price (an operator's, or a partner's customer's wholesale one), what one billing
 * period costs, and the transactions beyond those the plan includes with their cost. A priced plan
 * is charged the price it contracted (`Organization.contract`), or the price list's
 * (`listPrices`) when it predates contracts; a custom plan is charged what its contract agreed, and
 * has nothing included, charged or extra without one (it is quoted).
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
  const contract = organization.contract;
  const monthlyPrice = priced
    ? (contract?.monthlyPrice ?? listPrices[priced])
    : contract?.monthlyPrice;
  const allowance: Allowance | undefined = priced
    ? planAllowanceOf(priced, monthlyPrice)
    : contract?.transactions
      ? customAllowanceOf({
          transactions: contract.transactions,
          monthlyPrice: contract.monthlyPrice,
        })
      : undefined;
  const terms = priced
    ? termsOf(priced)
    : allowance && { users: null, transactions: allowance.transactions };
  const extra = allowance ? Math.max(0, used - allowance.transactions) : 0;
  return {
    discount,
    terms,
    allowance,
    extra,
    monthlyPrice: allowance && allowance.monthlyPrice,
    charge: allowance
      ? planChargeFor(allowance.monthlyPrice, organization.billingInterval, discount)
      : null,
    overageUnitPrice: allowance ? overageUnitPriceFor(allowance) : null,
    overageAmount: allowance ? overageAmountFor(allowance, extra) : null,
  };
}
