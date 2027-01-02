import type { Permission } from '@billingsoft/shared';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { resolvePermissions } from '../roles/permissions';
import { User } from '../users/user.model';
import { OrganizationMembership } from './membership.model';

/**
 * Whom BillingSoft e-mails about something `organization` must act on: its active users holding
 * `permission`. Nobody when it is a partner's customer, even one with users of its own: the partner
 * offers the service under its own name, hears of it through the webhook, and tells its customers
 * itself. Runs in the Organization's tenant context (roles are tenant-owned).
 */
export async function noticeRecipients(
  organization: Pick<OrganizationDocument, '_id' | 'partnerId'>,
  permission: Permission,
): Promise<string[]> {
  if (organization.partnerId) return [];
  const memberships = await OrganizationMembership.find({
    organizationId: organization._id,
    isActive: true,
  });
  const users = await User.find({
    _id: { $in: memberships.map((membership) => membership.userId) },
    isActive: true,
  });
  const emails = new Map(users.map((user) => [String(user._id), user.email]));
  const recipients: string[] = [];
  for (const membership of memberships) {
    const email = emails.get(String(membership.userId));
    if (email && (await resolvePermissions(membership)).includes(permission)) {
      recipients.push(email);
    }
  }
  return recipients;
}
