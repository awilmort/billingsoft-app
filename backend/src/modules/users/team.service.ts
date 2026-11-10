import type {
  InviteUserRequest,
  RoleChoice,
  TeamMember,
  UpdateMembershipRequest,
} from '@billingsoft/shared';
import mongoose, { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { userActor } from '../../lib/actor';
import { recordAudit } from '../audit/audit';
import type { AuditAction } from '../audit/auditEvent.model';
import type { AuthService } from '../auth/auth.service';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role } from '../roles/role.model';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import { User } from './user.model';

export interface TeamDependencies {
  logger: Logger;
  /** Emails a new user the link to choose their password. */
  auth: Pick<AuthService, 'sendAccountSetup'>;
  /** Knows whether the plan has a user left to give. */
  subscriptions: Pick<Subscriptions, 'assertUserSeatAvailable'>;
  now: () => Date;
}

type StoredMembership = InstanceType<typeof OrganizationMembership>;

const refused = (status: 404 | 409 | 400, message: string, field?: string) =>
  new AppError(
    status,
    status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION_ERROR' : 'CONFLICT',
    message,
    field ? { [field]: message } : undefined,
  );

/**
 * The current Organization's users (implementation plan 8.2): inviting, changing a role,
 * deactivating and reactivating a membership. Memberships are global records, so every query here
 * names the Organization. Each change commits with its audit record. The owner's membership and
 * one's own are never changed here: an Organization always keeps an owner, and nobody locks
 * themselves out or promotes themselves.
 */
export function createTeam({ logger, auth, subscriptions, now }: TeamDependencies) {
  const organizationId = () => currentOrganizationId('Managing users');

  async function roleChoices(): Promise<RoleChoice[]> {
    const roles = await Role.find().sort({ isSystem: -1, name: 1 });
    return roles.map((role) => ({
      id: String(role._id),
      name: role.name,
      isSystem: role.isSystem,
    }));
  }

  async function toMember(membership: StoredMembership): Promise<TeamMember> {
    const [user, role] = await Promise.all([
      User.findById(membership.userId).select('+passwordHash'),
      Role.findById(membership.roleId),
    ]);
    return memberOf(membership, user!, role?.name ?? null);
  }

  const memberOf = (
    membership: StoredMembership,
    user: { _id: Types.ObjectId; name: string; email: string; passwordHash?: string | null },
    roleName: string | null,
  ): TeamMember => ({
    userId: String(user._id),
    name: user.name,
    email: user.email,
    roleId: String(membership.roleId),
    roleName,
    isOrgOwner: membership.isOrgOwner,
    isActive: membership.isActive,
    pending: !user.passwordHash,
  });

  async function requireRole(roleId: string) {
    const role = Types.ObjectId.isValid(roleId) ? await Role.findById(roleId) : null;
    if (!role) throw refused(400, 'Elija un rol de la organización.', 'roleId');
    return role;
  }

  async function membershipOf(userId: string): Promise<StoredMembership> {
    const membership = Types.ObjectId.isValid(userId)
      ? await OrganizationMembership.findOne({ organizationId: organizationId(), userId })
      : null;
    if (!membership) throw refused(404, 'Usuario no encontrado.');
    return membership;
  }

  return {
    async list(): Promise<{ members: TeamMember[]; roles: RoleChoice[] }> {
      const [memberships, roles] = await Promise.all([
        OrganizationMembership.find({ organizationId: organizationId() }),
        roleChoices(),
      ]);
      const users = await User.find({ _id: { $in: memberships.map((m) => m.userId) } }).select(
        '+passwordHash',
      );
      const byId = new Map(users.map((user) => [String(user._id), user]));
      const roleNames = new Map(roles.map((role) => [role.id, role.name]));
      const members = memberships.map((membership) =>
        memberOf(
          membership,
          byId.get(String(membership.userId))!,
          roleNames.get(String(membership.roleId)) ?? null,
        ),
      );
      members.sort((a, b) => a.name.localeCompare(b.name, 'es') || a.email.localeCompare(b.email));
      return { members, roles };
    },

    /**
     * Gives `email` a membership with `roleId`. A person already in BillingSoft keeps their account
     * (and name); a new one is created and emailed a link to choose a password.
     */
    async invite(request: InviteUserRequest, actorId: Types.ObjectId): Promise<TeamMember> {
      const role = await requireRole(request.roleId);
      const email = request.email.trim().toLowerCase();
      const existing = await User.findOne({ email }).select('+passwordHash');
      if (existing && !existing.isActive) {
        throw refused(409, 'Este usuario está desactivado en BillingSoft.', 'email');
      }
      if (existing) {
        const membership = await OrganizationMembership.findOne({
          organizationId: organizationId(),
          userId: existing._id,
        });
        if (membership) {
          throw refused(
            409,
            membership.isActive
              ? 'Esta persona ya forma parte de la organización.'
              : 'Esta persona ya fue desactivada en la organización: reactívela.',
            'email',
          );
        }
      }

      await subscriptions.assertUserSeatAvailable();
      const { user, membership } = await mongoose.connection.transaction(async (session) => {
        const user =
          existing ?? (await User.create([{ email, name: request.name }], { session }))[0]!;
        const [membership] = await OrganizationMembership.create(
          [{ userId: user._id, organizationId: organizationId(), roleId: role._id }],
          { session },
        );
        await recordAudit(
          {
            actor: userActor(actorId),
            action: 'user.invited',
            targetUserId: user._id,
            details: { email, role: role.name },
          },
          logger,
          session,
        );
        return { user, membership: membership! };
      });
      if (!existing) {
        const organization = await Organization.findById(organizationId());
        await auth.sendAccountSetup(user, organization!.razonSocial, now());
      }
      return memberOf(membership, user, role.name);
    },

    /** Applies a role change and/or (de)activation to `userId`'s membership. */
    async update(
      userId: string,
      changes: UpdateMembershipRequest,
      actorId: Types.ObjectId,
    ): Promise<TeamMember> {
      const membership = await membershipOf(userId);
      if (membership.isOrgOwner) {
        throw refused(409, 'El propietario de la organización no se puede modificar.');
      }
      if (membership.userId.equals(actorId)) {
        throw refused(409, 'No puede modificar su propia membresía.');
      }
      if (changes.isActive && !membership.isActive) await subscriptions.assertUserSeatAvailable();
      const role = changes.roleId ? await requireRole(changes.roleId) : undefined;
      const previous = role ? await Role.findById(membership.roleId) : null;

      await mongoose.connection.transaction(async (session) => {
        const audit = (action: AuditAction, details?: Record<string, unknown>) =>
          recordAudit(
            { actor: userActor(actorId), action, targetUserId: membership.userId, details },
            logger,
            session,
          );
        if (role && !role._id.equals(membership.roleId)) {
          membership.roleId = role._id;
          await audit('membership.role_changed', {
            from: previous?.name ?? null,
            to: role.name,
          });
        }
        if (changes.isActive !== undefined && changes.isActive !== membership.isActive) {
          membership.isActive = changes.isActive;
          await audit(changes.isActive ? 'membership.reactivated' : 'membership.deactivated');
        }
        await membership.save({ session });
      });
      return toMember(membership);
    },
  };
}

export type Team = ReturnType<typeof createTeam>;
