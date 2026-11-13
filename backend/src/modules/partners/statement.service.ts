import { CURRENCY, sumPesos, type MonthlyPrices, type PartnerStatement } from '@billingsoft/shared';
import { dominicanMonth } from '../../lib/dominicanTime';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { currentPrices } from '../billing/planPrices';
import { billingOf, transactionsFilter } from '../subscriptions/billing';
import { transactionsByOrganization } from '../subscriptions/usage';

export interface PartnerStatementDependencies {
  logger: Logger;
  now: () => Date;
}

/** One plan's line: what `billingOf` says it comes to after `used` transactions this month. */
function lineOf(organization: OrganizationDocument, used: number, prices: MonthlyPrices) {
  const { terms, extra, charge, overageAmount } = billingOf(organization, used, prices);
  return {
    plan: organization.plan,
    billingInterval: organization.billingInterval,
    charge,
    transactions: { used, included: terms?.transactions ?? null, extra },
    overageAmount,
  };
}

/**
 * What a partner owes BillingSoft (BILLINGSOFT_ARCHITECTURE.md §4.5): its own plan, and each active
 * customer's plan at the partner's price, with this Dominican month's extra transactions. Plans
 * paid monthly and the month's extra transactions add up as the monthly total; a plan paid a year
 * up front is a whole year's charge, so it adds up apart. A deactivated customer is no longer
 * charged. It is worked out with the same `billingOf` a customer's own subscription uses, so the
 * two cannot disagree.
 */
export function createPartnerStatement({ logger, now }: PartnerStatementDependencies) {
  return {
    /**
     * The statement of the current tenant — the partner — for this month, as `actor` (who asked,
     * for the record of the cross-Organization read it needs).
     */
    async current(actor: string): Promise<PartnerStatement> {
      const partnerId = currentOrganizationId('Reading the partner statement');
      const period = dominicanMonth(now());
      const [partner, customers, ownUsed, prices] = await Promise.all([
        Organization.findById(partnerId),
        Organization.find({ partnerId, isActive: true }).sort({ createdAt: 1, _id: 1 }),
        EcfDocument.countDocuments(transactionsFilter(period)),
        currentPrices(),
      ]);
      if (!partner) throw new Error(`Organization ${String(partnerId)} not found`);
      const used = await transactionsByOrganization(
        customers.map((customer) => customer._id),
        period,
        { reason: 'read the usage of a partner’s customers for its statement', actor, logger },
      );

      const platform = lineOf(partner, ownUsed, prices);
      const lines = customers.map((customer) => ({
        id: String(customer._id),
        externalRef: customer.externalRef!,
        razonSocial: customer.razonSocial,
        ...lineOf(customer, used.get(String(customer._id)) ?? 0, prices),
      }));
      const all = [platform, ...lines];
      return {
        currency: CURRENCY,
        period: { start: period.start.toISOString(), end: period.end.toISOString() },
        platform,
        customers: lines,
        totals: {
          monthly: sumPesos(
            all.flatMap(({ billingInterval, charge, overageAmount }) => [
              billingInterval === 'monthly' ? (charge?.total ?? 0) : 0,
              overageAmount ?? 0,
            ]),
          ),
          annual: sumPesos(
            all.map(({ billingInterval, charge }) =>
              billingInterval === 'annual' ? (charge?.total ?? 0) : 0,
            ),
          ),
        },
      };
    },
  };
}

export type PartnerStatementService = ReturnType<typeof createPartnerStatement>;
