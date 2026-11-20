import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { OrganizationMembership } from '../memberships/membership.model';
import { User } from '../users/user.model';

/** The email of each Organization's owner, by Organization id: one lookup for a whole list. */
export async function ownerEmails(
  organizationIds: OrganizationDocument['_id'][],
): Promise<Map<string, string>> {
  if (organizationIds.length === 0) return new Map();
  const owners = await OrganizationMembership.find({
    organizationId: { $in: organizationIds },
    isOrgOwner: true,
    isActive: true,
  }).select('organizationId userId');
  const users = await User.find({ _id: { $in: owners.map((owner) => owner.userId) } }).select(
    'email',
  );
  const emails = new Map(users.map((user) => [String(user._id), user.email]));
  return new Map(
    owners.flatMap((owner) => {
      const email = emails.get(String(owner.userId));
      return email ? [[String(owner.organizationId), email] as [string, string]] : [];
    }),
  );
}

/**
 * Where an Organization's charges and receipts go: its billing email, its own, or its owner's.
 * None when it has no one to send to.
 */
export async function billingRecipient(
  organization: Pick<OrganizationDocument, '_id' | 'email' | 'billing'>,
): Promise<string | undefined> {
  const configured = organization.billing?.email || organization.email;
  if (configured) return configured;
  const owner = await OrganizationMembership.findOne({
    organizationId: organization._id,
    isOrgOwner: true,
    isActive: true,
  });
  return owner ? (await User.findById(owner.userId))?.email : undefined;
}
