import {
  canonicalEmail,
  type Invitation as InvitationBody,
  type InviteUserRequest,
  type RoleChoice,
  type TeamMember,
  type UpdateMembershipRequest,
} from '@billingsoft/shared';
import mongoose, { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { userActor } from '../../lib/actor';
import type { EmailSender } from '../../lib/email';
import { generateToken, hashToken } from '../../lib/token';
import { recordAudit } from '../audit/audit';
import type { AuditAction } from '../audit/auditEvent.model';
import { invitationEmail } from '../auth/auth.emails';
import { Invitation } from '../invitations/invitation.model';
import { INVITATION_TTL_DAYS, INVITATION_TTL_MS } from '../invitations/invitations.service';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role } from '../roles/role.model';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import { User } from './user.model';

export interface TeamDependencies {
  logger: Logger;
  /** Sends the invitations. */
  emailSender: EmailSender;
  /** The dashboard's origin, the base of the link in an invitation. */
  appOrigin: string;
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
 * Invitations an Organization may have waiting at once. Each one e-mails a stranger from
 * BillingSoft's domain, so the number is bounded whatever the plan's seats (a trial's included).
 */
export const MAX_PENDING_INVITATIONS = 25;

/**
 * The current Organization's users (implementation plan 8.2): inviting, changing a role,
 * deactivating and reactivating a membership. Memberships are global records, so every query here
 * names the Organization. Each change commits with its audit record. The owner's membership and
 * one's own are never changed here: an Organization always keeps an owner, and nobody locks
 * themselves out or promotes themselves.
 */
export function createTeam({
  logger,
  emailSender,
  appOrigin,
  subscriptions,
  now,
}: TeamDependencies) {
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

  const pendingInvitations = () =>
    Invitation.find({
      organizationId: organizationId(),
      state: 'pending',
      expiresAt: { $gt: now() },
    }).sort({ createdAt: -1 });

  const toInvitation = (
    invitation: InstanceType<typeof Invitation>,
    roleName: string | null,
  ): InvitationBody => ({
    id: String(invitation._id),
    name: invitation.name,
    email: invitation.email,
    roleId: String(invitation.roleId),
    roleName,
    invitedAt: invitation.createdAt.toISOString(),
    expiresAt: invitation.expiresAt.toISOString(),
  });

  return {
    async list(): Promise<{
      members: TeamMember[];
      roles: RoleChoice[];
      invitations: InvitationBody[];
    }> {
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
      const roleNamesById = new Map(roles.map((role) => [role.id, role.name]));
      const invitations = (await pendingInvitations()).map((invitation) =>
        toInvitation(invitation, roleNamesById.get(String(invitation.roleId)) ?? null),
      );
      return { members, roles, invitations };
    },

    /**
     * Invites `email` with `roleId`: e-mails them a link, and adds them only if they accept it
     * (invitations.service.ts). Nothing here depends on whether the address already has a
     * BillingSoft account, so the answer never reveals it. Inviting an address that already has a
     * waiting invitation replaces it — a fresh link, the role chosen now — which is how one is sent
     * again. Someone already in the Organization is refused: the inviter sees their own members.
     */
    async invite(request: InviteUserRequest, actorId: Types.ObjectId): Promise<InvitationBody> {
      const role = await requireRole(request.roleId);
      const email = request.email.trim().toLowerCase();
      const emailCanonical = canonicalEmail(email);

      const account = await User.exists({ $or: [{ email }, { emailCanonical }] });
      const membership = account
        ? await OrganizationMembership.findOne({
            organizationId: organizationId(),
            userId: account._id,
          })
        : null;
      if (membership) {
        throw refused(
          409,
          membership.isActive
            ? 'Esta persona ya forma parte de la organización.'
            : 'Esta persona ya fue desactivada en la organización: reactívela.',
          'email',
        );
      }

      await subscriptions.assertUserSeatAvailable();
      const waiting = await pendingInvitations();
      const replacing = waiting.some((invitation) => invitation.emailCanonical === emailCanonical);
      if (!replacing && waiting.length >= MAX_PENDING_INVITATIONS) {
        throw refused(
          409,
          `Ya hay ${MAX_PENDING_INVITATIONS} invitaciones pendientes. Espere a que las acepten o cancele alguna.`,
          'email',
        );
      }

      const token = generateToken();
      const at = now();
      const invitation = await mongoose.connection.transaction(async (session) => {
        await Invitation.updateMany(
          { organizationId: organizationId(), emailCanonical, state: 'pending' },
          { state: 'revoked', resolvedAt: at },
          { session },
        );
        const [created] = await Invitation.create(
          [
            {
              organizationId: organizationId(),
              email,
              emailCanonical,
              name: request.name,
              roleId: role._id,
              invitedBy: actorId,
              tokenHash: hashToken(token),
              expiresAt: new Date(at.getTime() + INVITATION_TTL_MS),
            },
          ],
          { session },
        );
        await recordAudit(
          {
            actor: userActor(actorId),
            action: 'user.invited',
            details: { email, role: role.name },
          },
          logger,
          session,
        );
        return created!;
      });

      const [organization, inviter] = await Promise.all([
        Organization.findById(organizationId()),
        User.findById(actorId, { name: 1 }),
      ]);
      const link = `${appOrigin}/aceptar-invitacion?token=${encodeURIComponent(token)}`;
      // In the background: how long sending takes must not tell whether the address has an account.
      emailSender
        .send(
          invitationEmail(
            email,
            organization!.razonSocial,
            inviter?.name ?? 'Un administrador',
            link,
            INVITATION_TTL_DAYS,
            appOrigin,
          ),
        )
        .catch((err: unknown) => {
          logger.error({ err, purpose: 'invitation' }, 'Email delivery failed');
        });
      return toInvitation(invitation, role.name);
    },

    /** Cancels a waiting invitation: its link stops working. */
    async revokeInvitation(invitationId: string, actorId: Types.ObjectId): Promise<void> {
      await mongoose.connection.transaction(async (session) => {
        const invitation = Types.ObjectId.isValid(invitationId)
          ? await Invitation.findOneAndUpdate(
              { _id: invitationId, organizationId: organizationId(), state: 'pending' },
              { state: 'revoked', resolvedAt: now() },
              { session },
            )
          : null;
        if (!invitation) throw refused(404, 'Invitación no encontrada.');
        await recordAudit(
          {
            actor: userActor(actorId),
            action: 'invitation.revoked',
            details: { email: invitation.email },
          },
          logger,
          session,
        );
      });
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
