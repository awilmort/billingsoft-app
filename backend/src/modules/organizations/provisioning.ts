import { canonicalEmail } from '@billingsoft/shared';
import { mongo, type ClientSession, type Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import type { AuthService } from '../auth/auth.service';
import { OrganizationMembership } from '../memberships/membership.model';
import { Role, SYSTEM_ROLES } from '../roles/role.model';
import { User } from '../users/user.model';
import { Organization, type OrganizationAttributes } from './organization.model';

/** What an Organization is provisioned with: its fiscal identity and where it came from. */
export type NewOrganization = Pick<
  OrganizationAttributes,
  'razonSocial' | 'rnc' | 'plan' | 'address'
> &
  Partial<
    Pick<
      OrganizationAttributes,
      'ambiente' | 'partnerId' | 'externalRef' | 'billingInterval' | 'trialEndsAt' | 'contract'
    >
  >;

export interface NewAdmin {
  name: string;
  email: string;
}

/**
 * Provisions an Organization in `session`: the Organization (onboarding `pending`), its system
 * roles, and its first admin — an existing user gains the membership, a new one is created. Shared
 * by the platform console and by partners; each wraps it in its own transaction, with its own audit
 * record.
 *
 * The first admin of an ordinary Organization holds the `admin` role and owns it. A partner's
 * customer gets the `certifier` role alone, and its admin does not own it: ownership bypasses
 * every permission, which would undo the restriction (§6.4).
 */
export async function provisionOrganization(
  organizationFields: NewOrganization,
  admin: NewAdmin,
  session: ClientSession,
): Promise<{ organization: OrganizationDocument; adminUserId: Types.ObjectId }> {
  // The same mailbox under another alias is the same person: they gain the membership.
  let user = await User.findOne({
    $or: [{ email: admin.email }, { emailCanonical: canonicalEmail(admin.email) }],
  }).session(session);
  if (user && !user.isActive) {
    throw new AppError(409, 'CONFLICT', 'El usuario administrador indicado está desactivado.', {
      'admin.email': 'Este usuario está desactivado.',
    });
  }
  user ??= (await User.create([admin], { session }))[0]!;

  const isPartnerCustomer = !!organizationFields.partnerId;
  const systemRoles = isPartnerCustomer
    ? [SYSTEM_ROLES.certifier]
    : [SYSTEM_ROLES.admin, SYSTEM_ROLES.staff];

  const [organization] = await Organization.create([organizationFields], { session });
  const [adminRole] = await Role.create(
    systemRoles.map((role) => ({
      ...role,
      permissions: [...role.permissions],
      isSystem: true,
      organizationId: organization!._id,
    })),
    { session, ordered: true },
  );
  await OrganizationMembership.create(
    [
      {
        userId: user._id,
        organizationId: organization!._id,
        roleId: adminRole!._id,
        isOrgOwner: !isPartnerCustomer,
      },
    ],
    { session },
  );
  return { organization: organization!, adminUserId: user._id };
}

/**
 * Emails a new admin the link to choose their password; an existing user, who already has one, is
 * not. Answers whether an invitation went out.
 */
export async function inviteAdmin(
  auth: Pick<AuthService, 'sendAccountSetup'>,
  adminUserId: Types.ObjectId,
  organization: OrganizationDocument,
  now: Date,
): Promise<{ email: string; invited: boolean }> {
  const adminUser = await User.findById(adminUserId).select('+passwordHash');
  const invited = !adminUser!.passwordHash;
  if (invited) await auth.sendAccountSetup(adminUser!, organization.razonSocial, now);
  return { email: adminUser!.email, invited };
}

/**
 * The 409 for a unique key an Organization being provisioned already holds, or null when `err` is
 * not one: the RNC (one Organization per taxpayer) or the partner's identifier for it.
 */
export function duplicateOrganizationError(err: unknown): AppError | null {
  if (!(err instanceof mongo.MongoServerError) || err.code !== 11000) return null;
  const key = (err.keyPattern ?? {}) as Record<string, unknown>;
  if ('rnc' in key) {
    return new AppError(409, 'CONFLICT', 'Ya existe una organización con ese RNC.', {
      rnc: 'Ya existe una organización con ese RNC.',
    });
  }
  if ('externalRef' in key) {
    return new AppError(409, 'CONFLICT', 'Ya existe una organización con ese identificador.', {
      externalRef: 'Ya existe una organización con ese identificador.',
    });
  }
  return null;
}
