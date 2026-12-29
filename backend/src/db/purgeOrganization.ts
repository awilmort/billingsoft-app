import mongoose, { type ClientSession, type Schema, type Types } from 'mongoose';
import { isTenantScoped } from '../tenancy/tenantScopedPlugin';

/**
 * Deleting an Organization for good, which BillingSoft never does with a real one (retention,
 * BILLINGSOFT_ARCHITECTURE.md §3.8: its fiscal records are kept, and the models refuse every
 * delete). It exists for one thing: a partner's customer for testing (`Organization.sandbox`),
 * which was never a taxpayer, only ever worked in DGII's test environment, and holds nothing to
 * retain. The caller proves that; this only removes, through the driver, since the retention
 * hooks (rightly) refuse every Mongoose delete. Raw driver access is allowed in `src/db` alone.
 */

/**
 * Models that are not tenant-scoped but hold what belongs to the Organization: its users' access,
 * invitations, API keys and the sessions of the embeddable components.
 */
export const PURGED_GLOBAL_MODELS = [
  'ApiClient',
  'EmbedSession',
  'Invitation',
  'LinkRequest',
  'OrganizationMembership',
] as const;

/**
 * Models that name an Organization and are deliberately kept: BillingSoft's own books (what it
 * charged and collected), what operators did, and the terms accepted. A test customer has none of
 * the first, and the rest are BillingSoft's records, not the customer's.
 */
export const KEPT_MODELS_NAMING_AN_ORGANIZATION = [
  'BillingCharge',
  'BillingPayment',
  'CollectionMandate',
  'PackOrder',
  'PlatformAuditEvent',
  'TermsAcceptance',
  'TransferRequest',
] as const;

/** The models whose records `organizationId` owns, and so go with it. */
function purgedModelNames(): string[] {
  return mongoose
    .modelNames()
    .filter(
      (name) =>
        isTenantScoped(mongoose.model(name).schema as Schema) ||
        (PURGED_GLOBAL_MODELS as readonly string[]).includes(name),
    );
}

/** What was removed, by model: for the audit trail and for tests. */
export type PurgeCounts = Record<string, number>;

/**
 * Removes the Organization `organizationId`, and every record that belongs to it, in `session`.
 * Never call it for an Organization that is, or ever was, a taxpayer.
 */
export async function purgeOrganization(
  organizationId: Types.ObjectId,
  session: ClientSession,
): Promise<PurgeCounts> {
  const counts: PurgeCounts = {};
  for (const name of purgedModelNames()) {
    const { deletedCount } = await mongoose
      .model(name)
      .collection.deleteMany({ organizationId }, { session });
    if (deletedCount > 0) counts[name] = deletedCount;
  }
  await mongoose.model('Organization').collection.deleteOne({ _id: organizationId }, { session });
  return counts;
}
