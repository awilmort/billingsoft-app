import type { InvitationPreview } from '@billingsoft/shared';
import mongoose, { mongo, type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { hashPassword } from '../../lib/password';
import { hashToken } from '../../lib/token';
import { runWithTenant } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role } from '../roles/role.model';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import { User } from '../users/user.model';
import { Invitation } from './invitation.model';

/** How long an invitation can be accepted. */
export const INVITATION_TTL_DAYS = 7;
export const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;

const invalidLink = () =>
  new AppError(400, 'VALIDATION_ERROR', 'La invitación no es válida o ya venció.');

export interface InvitationsDependencies {
  logger: Logger;
  /** Knows whether the plan has a user left to give. */
  subscriptions: Pick<Subscriptions, 'assertUserSeatAvailable'>;
  now: () => Date;
}

/**
 * Opening and accepting an invitation, by whoever holds the e-mailed link (which proves they read
 * the mailbox it was sent to). Sending and revoking them is the Organization's side (team.service).
 *
 * Accepting is the only way an invitation adds anyone:
 *
 * - someone with an account accepts signed in as that account — holding the link is not enough to
 *   attach an existing account to an Organization, because the link may be forwarded or leaked;
 * - someone with no account (or one never activated) chooses a password, which creates the account.
 */
export function createInvitations({ logger, subscriptions, now }: InvitationsDependencies) {
  async function pendingOf(token: string) {
    const invitation = await Invitation.findOne({
      tokenHash: hashToken(token),
      state: 'pending',
      expiresAt: { $gt: now() },
    });
    const organization =
      invitation &&
      (await Organization.findOne({ _id: invitation.organizationId, isActive: true }));
    if (!invitation || !organization) throw invalidLink();
    return { invitation, organization };
  }

  /** The account of the invitation's mailbox, as typed or through any alias of it. */
  const accountOf = (invitation: { email: string; emailCanonical: string }) =>
    User.findOne({
      $or: [{ email: invitation.email }, { emailCanonical: invitation.emailCanonical }],
    }).select('+passwordHash');

  return {
    async preview(token: string): Promise<InvitationPreview> {
      const { invitation, organization } = await pendingOf(token);
      const account = await accountOf(invitation);
      return {
        organizationName: organization.razonSocial,
        email: invitation.email,
        needsPassword: !account?.passwordHash,
      };
    },

    /** Accepts the invitation; `signedInUserId` is the session's user, when there is one. */
    async accept(
      token: string,
      { newPassword, signedInUserId }: { newPassword?: string; signedInUserId?: Types.ObjectId },
    ): Promise<void> {
      const { invitation } = await pendingOf(token);
      const account = await accountOf(invitation);

      if (account && !account.isActive) {
        throw new AppError(409, 'CONFLICT', 'Esta cuenta está desactivada en BillingSoft.');
      }
      const hasPassword = !!account?.passwordHash;
      if (hasPassword && !signedInUserId?.equals(account._id)) {
        throw new AppError(
          401,
          'UNAUTHENTICATED',
          `Inicie sesión con ${invitation.email} para aceptar la invitación.`,
        );
      }
      if (!hasPassword && !newPassword) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Elija una contraseña para continuar.', {
          newPassword: 'Elija una contraseña.',
        });
      }

      const passwordHash = hasPassword ? undefined : await hashPassword(newPassword!);
      const at = now();

      await runWithTenant(invitation.organizationId, async () => {
        // Roles belong to the Organization, so they are read with it in context.
        const role = await Role.findById(invitation.roleId);
        if (!role) {
          throw new AppError(409, 'CONFLICT', 'El rol de esta invitación ya no existe. Pida otra.');
        }
        await subscriptions.assertUserSeatAvailable();
        try {
          await mongoose.connection.transaction(async (session) => {
            // Atomic: of two simultaneous acceptances, one wins.
            const claimed = await Invitation.findOneAndUpdate(
              { _id: invitation._id, state: 'pending', expiresAt: { $gt: at } },
              { state: 'accepted', resolvedAt: at },
              { session },
            );
            if (!claimed) throw invalidLink();

            let userId: Types.ObjectId;
            if (account) {
              if (passwordHash) account.passwordHash = passwordHash;
              account.emailVerifiedAt ??= at;
              await account.save({ session });
              userId = account._id;
            } else {
              const [created] = await User.create(
                [
                  {
                    email: invitation.email,
                    name: invitation.name,
                    passwordHash,
                    emailVerifiedAt: at,
                  },
                ],
                { session },
              );
              userId = created!._id;
            }

            const membership = await OrganizationMembership.findOne({
              organizationId: invitation.organizationId,
              userId: userId,
            }).session(session);
            if (membership) {
              if (!membership.isActive) {
                throw new AppError(
                  409,
                  'CONFLICT',
                  'Su acceso a esta organización fue desactivado. Pida que lo reactiven.',
                );
              }
              return; // already in: nothing to add
            }
            await OrganizationMembership.create(
              [{ userId: userId, organizationId: invitation.organizationId, roleId: role._id }],
              { session },
            );
            await recordAudit(
              {
                actor: userActor(userId),
                action: 'invitation.accepted',
                targetUserId: userId,
                details: { email: invitation.email, role: role.name },
              },
              logger,
              session,
            );
          });
        } catch (err) {
          if (err instanceof mongo.MongoServerError && err.code === 11000) {
            throw new AppError(
              409,
              'CONFLICT',
              'Ya existe una cuenta con este correo. Inicie sesión para aceptar la invitación.',
            );
          }
          throw err;
        }
      });
      logger.info(
        { audit: 'invitation_accepted', organizationId: String(invitation.organizationId) },
        'Invitation accepted',
      );
    },
  };
}

export type Invitations = ReturnType<typeof createInvitations>;
