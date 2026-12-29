import { CURRENCY, sumPesos, type MonthlyPrices, type PartnerStatement } from '@billingsoft/shared';
import { dominicanPeriod } from '../../lib/dominicanTime';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { notChargedReason, owingProration } from '../billing/charges.service';
import { nextChargeDay } from '../billing/cycles';
import { currentPrices } from '../billing/planPrices';
import { billingOf } from '../subscriptions/billing';
import { quotaWindow, usageWindow } from '../billing/usageMonths';
import { cycleAnchorOf } from '../subscriptions/entitlement';
import { transactionsInWindows } from '../subscriptions/usage';

export interface PartnerStatementDependencies {
  logger: Logger;
  now: () => Date;
}

/**
 * One plan's line: what `billingOf` says it comes to after `used` transactions this month, as a
 * partner's customer is charged: monthly.
 */
function lineOf(organization: OrganizationDocument, used: number, prices: MonthlyPrices) {
  const { terms, extra, charge, overageAmount } = billingOf(
    { ...organization.toObject(), billingInterval: 'monthly' },
    used,
    prices,
  );
  return {
    plan: organization.plan,
    charge,
    transactions: { used, included: terms?.transactions ?? null, extra },
    overageAmount,
  };
}

/**
 * What a partner is charged (BILLINGSOFT_ARCHITECTURE.md §4.5): its own plan, and each active
 * customer's plan at the partner's price, each with the extra transactions of the current cycle so
 * far, and what customers added part-way through the cycle owe for the days they had. The plans and
 * those extra transactions add up as the monthly total. A deactivated customer is no longer charged, and a customer for testing never is.
 * It is worked out with the same `billingOf` a customer's own subscription uses, so the two cannot
 * disagree.
 */
export function createPartnerStatement({ logger, now }: PartnerStatementDependencies) {
  return {
    /**
     * The statement of the current tenant — the partner — now, as `actor` (who asked, for the
     * record of the cross-Organization read it needs).
     */
    async current(actor: string): Promise<PartnerStatement> {
      const partnerId = currentOrganizationId('Reading the partner statement');
      const [partner, customers, owing, prices] = await Promise.all([
        Organization.findById(partnerId),
        Organization.find({
          partnerId,
          isActive: true,
          sandbox: { $ne: true },
          // One that was linked with a term already paid costs the partner nothing until it ends.
          $or: [{ billableSince: { $exists: false } }, { billableSince: { $lte: now() } }],
        }).sort({ createdAt: 1, _id: 1 }),
        Organization.find(owingProration(partnerId, now())).select('pendingProration'),
        currentPrices(),
      ]);
      if (!partner) throw new Error(`Organization ${String(partnerId)} not found`);
      // Everyone's transactions are those of this calendar month, or since its plan started if
      // that was this month; the partner is charged for them once, after the month is over.
      const window = quotaWindow(cycleAnchorOf(partner, false), now());
      const period = dominicanPeriod(now());
      const windows = [partner, ...customers].map((organization) => ({
        id: organization._id,
        ...usageWindow(cycleAnchorOf(organization, false), period),
      }));
      const used = await transactionsInWindows(windows, {
        reason: 'read the usage of a partner and its customers for its statement',
        actor,
        logger,
      });

      const platform = lineOf(partner, used.get(String(partner._id)) ?? 0, prices);
      const prorated = new Map(
        owing.map((customer) => [String(customer._id), customer.pendingProration!.amount]),
      );
      const lines = customers.map((customer) => ({
        id: String(customer._id),
        externalRef: customer.externalRef!,
        razonSocial: customer.razonSocial,
        ...lineOf(customer, used.get(String(customer._id)) ?? 0, prices),
        ...(prorated.has(String(customer._id)) && { prorated: prorated.get(String(customer._id)) }),
      }));
      return {
        currency: CURRENCY,
        period: { start: window.start.toISOString(), end: window.end.toISOString() },
        nextChargeOn: notChargedReason(partner)
          ? null
          : nextChargeDay(cycleAnchorOf(partner, false), now()),
        platform,
        customers: lines,
        totals: {
          monthly: sumPesos([
            ...[platform, ...lines].flatMap(({ charge, overageAmount }) => [
              charge?.total ?? 0,
              overageAmount ?? 0,
            ]),
            // Owed, even by a customer deactivated since: it had the days.
            ...prorated.values(),
          ]),
        },
      };
    },
  };
}

export type PartnerStatementService = ReturnType<typeof createPartnerStatement>;
