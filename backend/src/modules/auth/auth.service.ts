import { Types } from 'mongoose';
import type { EmailSender } from '../../lib/email';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { hashPassword, verifyPassword } from '../../lib/password';
import type { SecretBox } from '../../lib/secretBox';
import { findActiveMembership, listUserOrganizations } from '../../tenancy/organizationResolution';
import type { AuthTokenPurpose } from '../authTokens/authToken.model';
import {
  consumeAuthToken,
  issueAuthToken,
  revokeAuthTokens,
} from '../authTokens/authToken.service';
import {
  createUserSession,
  revokeUserSessions,
  type SessionDocument,
} from '../sessions/session.service';
import { User } from '../users/user.model';
import { accountSetupEmail, emailVerificationEmail, passwordResetEmail } from './auth.emails';
import { verifyCredentials } from './credentials';
import { clearFailedLogins } from './lockout';
import { TWO_FACTOR_LOGIN_FIELDS } from './twoFactor';

const invalidLink = () =>
  new AppError(400, 'VALIDATION_ERROR', 'El enlace no es válido o ya venció.');

/** The purposes of a link that sets a password. */
type PasswordLinkPurpose = Extract<AuthTokenPurpose, 'password_reset' | 'account_setup'>;

export interface AuthServiceDependencies {
  emailSender: EmailSender;
  logger: Logger;
  /** The dashboard's origin, the base of every link in an email. */
  appOrigin: string;
  /** Opens sealed TOTP secrets, for users who turned on two-step verification. */
  totpSecrets: SecretBox;
}

/**
 * The Organization a new session starts in: the user's only one, or null when they have several
 * (the dashboard shows a picker) or none.
 */
async function initialOrganization(userId: Types.ObjectId): Promise<Types.ObjectId | null> {
  const organizations = await listUserOrganizations(userId);
  return organizations.length === 1 ? organizations[0]!._id : null;
}

export function createAuthService({
  emailSender,
  logger,
  appOrigin,
  totpSecrets,
}: AuthServiceDependencies) {
  /** Sends without delaying the response: how long sending takes must not reveal anything. */
  function sendInBackground(message: Parameters<EmailSender['send']>[0], purpose: string) {
    emailSender.send(message).catch((err: unknown) => {
      logger.error({ err, purpose }, 'Email delivery failed');
    });
  }

  const linkTo = (path: string, token: string) =>
    `${appOrigin}${path}?token=${encodeURIComponent(token)}`;

  /**
   * Sets a new password from an emailed link and ends every session of the user. Completing it
   * also proves control of the inbox, so it verifies the email and lifts any lock.
   */
  async function setPasswordFromLink(
    purpose: PasswordLinkPurpose,
    token: string,
    newPassword: string,
    now: Date,
  ) {
    const userId = await consumeAuthToken(token, purpose, now);
    const user = userId && (await User.findOne({ _id: userId, isActive: true }));
    if (!user) throw invalidLink();

    user.passwordHash = await hashPassword(newPassword);
    user.emailVerifiedAt ??= now;
    await user.save();
    await clearFailedLogins(User, user._id);
    await revokeUserSessions(user._id);
    logger.info({ audit: purpose, userId: String(user._id) }, 'Password set from emailed link');
  }

  return {
    /**
     * Checks credentials (credentials.ts: the password, and the TOTP code if the user turned two-step
     * verification on) and opens a session. The response never reveals whether an account exists.
     */
    async login(email: string, password: string, totpCode: string | undefined, now: Date) {
      const user = await User.findOne({ email }).select(`+passwordHash ${TWO_FACTOR_LOGIN_FIELDS}`);
      await verifyCredentials(User, user, password, totpCode, now, {
        totpSecrets,
        logger,
        logFields: { userId: String(user?._id) },
      });

      const created = await createUserSession(user!._id, await initialOrganization(user!._id), now);
      logger.info({ audit: 'login', userId: String(user!._id) }, 'Login');
      return created;
    },

    /**
     * Changes the password of the signed-in user and ends every other session they have, so a
     * thief holding one of them is signed out. The caller rotates the current session's token.
     */
    async changePassword(
      userId: Types.ObjectId,
      currentSession: SessionDocument,
      currentPassword: string,
      newPassword: string,
    ) {
      const user = await User.findById(userId).select('+passwordHash');
      if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
          currentPassword: 'La contraseña actual no es correcta.',
        });
      }

      user.passwordHash = await hashPassword(newPassword);
      await user.save();
      await revokeUserSessions(userId, currentSession._id);
      await revokeAuthTokens(userId, 'password_reset');
      logger.info({ audit: 'password_changed', userId: String(userId) }, 'Password changed');
    },

    /**
     * Points the session at another of the user's Organizations (the org-switcher). One they hold
     * no active membership in answers 404, exactly like one that does not exist.
     */
    async selectActiveOrganization(
      session: SessionDocument,
      userId: Types.ObjectId,
      organizationId: string,
    ) {
      const id = new Types.ObjectId(organizationId);
      if (!(await findActiveMembership(userId, id))) {
        throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
      }
      session.activeOrganizationId = id;
      await session.save();
      logger.info(
        { audit: 'organization_selected', userId: String(userId), organizationId },
        'Active Organization selected',
      );
    },

    /**
     * Emails a reset link when `email` belongs to an active user. The caller answers the same way
     * either way, and the email goes out in the background, so neither the answer nor its timing
     * reveals whether the address is registered.
     */
    async requestPasswordReset(email: string, now: Date) {
      const user = await User.findOne({ email, isActive: true });
      if (!user) return;

      const token = await issueAuthToken(user._id, 'password_reset', now);
      sendInBackground(
        passwordResetEmail(user.email, linkTo('/restablecer-contrasena', token), appOrigin),
        'password_reset',
      );
    },

    confirmPasswordReset: (token: string, newPassword: string, now: Date) =>
      setPasswordFromLink('password_reset', token, newPassword, now),

    /**
     * Emails a user provisioned without a password the link to choose one (platform provisioning,
     * implementation plan 1.4).
     */
    async sendAccountSetup(
      user: { _id: Types.ObjectId; email: string },
      organizationName: string,
      now: Date,
    ) {
      const token = await issueAuthToken(user._id, 'account_setup', now);
      sendInBackground(
        accountSetupEmail(
          user.email,
          organizationName,
          linkTo('/activar-cuenta', token),
          appOrigin,
        ),
        'account_setup',
      );
    },

    confirmAccountSetup: (token: string, newPassword: string, now: Date) =>
      setPasswordFromLink('account_setup', token, newPassword, now),

    /** Emails a verification link to the signed-in user, unless their email is already verified. */
    async requestEmailVerification(userId: Types.ObjectId, now: Date) {
      const user = await User.findById(userId);
      if (!user || user.emailVerifiedAt) return;

      const token = await issueAuthToken(user._id, 'email_verification', now);
      sendInBackground(
        emailVerificationEmail(user.email, linkTo('/verificar-correo', token), appOrigin),
        'email_verification',
      );
    },

    async confirmEmailVerification(token: string, now: Date) {
      const userId = await consumeAuthToken(token, 'email_verification', now);
      if (!userId) throw invalidLink();
      await User.updateOne({ _id: userId, emailVerifiedAt: null }, { emailVerifiedAt: now });
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
