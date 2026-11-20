import { Organization } from '../organizations/organization.model';
import { isPrepaid } from '../subscriptions/entitlement';
import { BillingCharge } from './billingCharge.model';

export interface LegacyOrganization {
  id: string;
  razonSocial: string;
  rnc: string;
  plan: string;
}

export interface LegacyCustomers {
  /** Billed monthly in arrears before card billing existed: they keep being billed by hand. */
  paying: LegacyOrganization[];
  /** On a trial that has not ended: they pay by card when it does. */
  trial: LegacyOrganization[];
  /** Eligible for card billing, never billed and not on a trial (an old test, an internal one). */
  unbilled: LegacyOrganization[];
}

/**
 * Sorts the Organizations that card billing would now take over (`isPrepaid`) by what they were
 * before it: ones BillingSoft already charged a month in arrears, which must be marked as billed by
 * hand or they would stop being charged and, once blocking is on, be locked; ones still on a trial,
 * which are meant to subscribe by card; and the rest, for a person to decide.
 */
export async function findLegacyCustomers(
  issuerId: string | null,
  now: Date,
): Promise<LegacyCustomers> {
  const organizations = await Organization.find({ isActive: true })
    .select('razonSocial rnc plan partnerId billing trialEndsAt term')
    .sort({ razonSocial: 1 });
  const eligible = organizations.filter((organization) => isPrepaid(organization, issuerId));
  const billed = new Set(
    (
      await BillingCharge.distinct('organizationId', {
        organizationId: { $in: eligible.map((organization) => organization._id) },
        kind: 'monthly',
        status: { $ne: 'void' },
      })
    ).map(String),
  );
  const result: LegacyCustomers = { paying: [], trial: [], unbilled: [] };
  for (const organization of eligible) {
    const row = {
      id: String(organization._id),
      razonSocial: organization.razonSocial,
      rnc: organization.rnc,
      plan: organization.plan,
    };
    if (organization.term) continue; // already pays by card
    if (billed.has(row.id)) result.paying.push(row);
    else if (organization.trialEndsAt && organization.trialEndsAt > now) result.trial.push(row);
    else result.unbilled.push(row);
  }
  return result;
}
