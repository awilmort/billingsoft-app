import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { OrganizationMembership } from '../memberships/membership.model';
import { User } from '../users/user.model';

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
