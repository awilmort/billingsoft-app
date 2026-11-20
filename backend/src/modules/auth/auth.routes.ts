import {
  acceptInvitationRequestSchema,
  emailedTokenSchema,
  emailVerificationConfirmSchema,
  loginRequestSchema,
  passwordResetRequestSchema,
  selectOrganizationRequestSchema,
  setPasswordFromLinkSchema,
  type AcceptInvitationRequest,
  type EmailVerificationConfirm,
  type LoginRequest,
  type PasswordResetRequest,
  type SelectOrganizationRequest,
  type SetPasswordFromLink,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Turnstile } from '../../lib/turnstile';
import {
  loginRateLimit,
  passwordResetAddressRateLimit,
  passwordResetRateLimit,
  perUserHourlyRateLimit,
} from '../../middleware/rateLimit';
import { requireAuth } from '../../middleware/session';
import { requireHuman } from '../../middleware/turnstile';
import { validateBody } from '../../middleware/validate';
import type { Invitations } from '../invitations/invitations.service';
import { clearSessionCookie, deleteSession, setSessionCookie } from '../sessions/session.service';
import type { AuthService } from './auth.service';

/**
 * `/api/auth/*` (implementation plan 1.2). There is deliberately no registration endpoint: new
 * Organizations and their users are provisioned by the platform (Locked-in Decision #8).
 */
export function authRouter(
  auth: AuthService,
  invitations: Invitations,
  turnstile: Turnstile,
  now: () => Date,
): Router {
  const router = Router();

  router.post('/login', validateBody(loginRequestSchema), loginRateLimit(), async (req, res) => {
    const { email, password, totpCode } = req.body as LoginRequest;
    // A session already in the browser is replaced, never reused across a login (fixation).
    if (req.authSession) await deleteSession(req.authSession._id);

    const { token, session } = await auth.login(email, password, totpCode, now());
    setSessionCookie(res, token, session);
    res.status(204).end();
  });

  router.post('/logout', async (req, res) => {
    if (req.authSession) await deleteSession(req.authSession._id);
    clearSessionCookie(res);
    res.status(204).end();
  });

  router.post(
    '/password-reset',
    validateBody(passwordResetRequestSchema),
    passwordResetRateLimit(),
    passwordResetAddressRateLimit(),
    requireHuman(turnstile, 'password-reset'),
    async (req, res) => {
      await auth.requestPasswordReset((req.body as PasswordResetRequest).email, now());
      res.status(204).end();
    },
  );

  router.post(
    '/password-reset/confirm',
    validateBody(setPasswordFromLinkSchema),
    async (req, res) => {
      const { token, newPassword } = req.body as SetPasswordFromLink;
      await auth.confirmPasswordReset(token, newPassword, now());
      res.status(204).end();
    },
  );

  /** A provisioned user's first password, from the link emailed when their access was created. */
  router.post(
    '/account-setup/confirm',
    validateBody(setPasswordFromLinkSchema),
    async (req, res) => {
      const { token, newPassword } = req.body as SetPasswordFromLink;
      await auth.confirmAccountSetup(token, newPassword, now());
      res.status(204).end();
    },
  );

  /**
   * An invitation e-mailed to someone: what it is for (`GET`), and accepting it (`POST`). Open to
   * whoever holds the link, which proves they read the mailbox; a session, when there is one, is
   * what lets an existing account accept (invitations.service.ts).
   */
  router.get('/invitation', async (req, res) => {
    const token = emailedTokenSchema.safeParse(req.query.token);
    if (!token.success) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'La invitación no es válida o ya venció.' },
      });
      return;
    }
    res.set('Cache-Control', 'no-store').json(await invitations.preview(token.data));
  });

  router.post(
    '/invitation/accept',
    validateBody(acceptInvitationRequestSchema),
    async (req, res) => {
      const { token, newPassword } = req.body as AcceptInvitationRequest;
      await invitations.accept(token, { newPassword, signedInUserId: req.user?.userId });
      res.status(204).end();
    },
  );

  /** The org-switcher: no logout, no new token — the session row now names another Organization. */
  router.post(
    '/active-organization',
    requireAuth,
    validateBody(selectOrganizationRequestSchema),
    async (req, res) => {
      const { organizationId } = req.body as SelectOrganizationRequest;
      await auth.selectActiveOrganization(req.authSession!, req.user!.userId, organizationId);
      res.status(204).end();
    },
  );

  router.post('/email-verification', requireAuth, perUserHourlyRateLimit(5), async (req, res) => {
    await auth.requestEmailVerification(req.user!.userId, now());
    res.status(204).end();
  });

  router.post(
    '/email-verification/confirm',
    validateBody(emailVerificationConfirmSchema),
    async (req, res) => {
      await auth.confirmEmailVerification((req.body as EmailVerificationConfirm).token, now());
      res.status(204).end();
    },
  );

  return router;
}
