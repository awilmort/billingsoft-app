import {
  canonicalEmail,
  TERMS_VERSION,
  TRIAL_DAYS,
  type ParsedSignupRequest,
  type SignupResponse,
} from '@billingsoft/shared';
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import type { AuthService } from '../auth/auth.service';
import { Organization } from '../organizations/organization.model';
import { duplicateOrganizationError, provisionOrganization } from '../organizations/provisioning';
import { TermsAcceptance } from '../subscriptions/termsAcceptance.model';
import { User } from '../users/user.model';

const SIGNUP_ACTOR = 'system:signup';
const DAY = 24 * 60 * 60 * 1000;

export interface SignupDependencies {
  logger: Logger;
  /** Emails the administrator the link to choose their password. */
  auth: Pick<AuthService, 'sendAccountSetup'>;
  now: () => Date;
}

/**
 * Self-service sign-up (`POST /api/signup`): a business starts a free trial of the plan it chose.
 * Provisions its Organization like the platform console does — in the DGII test environment, with
 * its administrator as owner — with a trial that ends after `TRIAL_DAYS` days, and no payment
 * method. The administrator proves the e-mail is theirs by using the link sent there.
 *
 * Only a new person can sign up: attaching a stranger's existing account to an Organization they
 * did not ask for is not something an unauthenticated request may do.
 */
export function createSignup({ logger, auth, now }: SignupDependencies) {
  return {
    async signUp(
      { admin, plan, billingInterval, acceptTerms: _accepted, ...business }: ParsedSignupRequest,
      origin: { ip?: string; userAgent?: string } = {},
    ): Promise<SignupResponse> {
      // Any alias of an existing mailbox counts as that account: `a+1@gmail.com` is `a@gmail.com`.
      const emailCanonical = canonicalEmail(admin.email);
      if (await User.exists({ $or: [{ email: admin.email }, { emailCanonical }] })) {
        throw new AppError(
          409,
          'CONFLICT',
          'Este correo ya tiene una cuenta en BillingSoft. Escríbanos para añadir su empresa.',
          { 'admin.email': 'Este correo ya tiene una cuenta en BillingSoft.' },
        );
      }

      const startedAt = now();
      let created;
      try {
        created = await runAsPlatform(
          { reason: 'self-service sign-up', actor: SIGNUP_ACTOR, logger },
          () =>
            mongoose.connection.transaction(async (session) => {
              const provisioned = await provisionOrganization(
                {
                  ...business,
                  plan,
                  billingInterval,
                  trialEndsAt: new Date(startedAt.getTime() + TRIAL_DAYS * DAY),
                },
                admin,
                session,
              );
              // Whoever signs up ticks the box for the terms in force: kept as the evidence of it.
              await TermsAcceptance.create(
                [
                  {
                    organizationId: provisioned.organization._id,
                    userId: provisioned.adminUserId,
                    version: TERMS_VERSION,
                    context: 'signup',
                    acceptedAt: startedAt,
                    ...(origin.ip && { ip: origin.ip.slice(0, 64) }),
                    ...(origin.userAgent && { userAgent: origin.userAgent.slice(0, 300) }),
                  },
                ],
                { session },
              );
              await Organization.updateOne(
                { _id: provisioned.organization._id },
                {
                  $set: {
                    acceptedTerms: {
                      version: TERMS_VERSION,
                      acceptedAt: startedAt,
                      acceptedBy: provisioned.adminUserId,
                    },
                  },
                },
                { session },
              );
              await runWithTenant(provisioned.organization._id, () =>
                recordAudit(
                  {
                    actor: SIGNUP_ACTOR,
                    action: 'organization.signed_up',
                    details: { rnc: business.rnc, plan, billingInterval },
                  },
                  logger,
                  session,
                ),
              );
              return provisioned;
            }),
        );
      } catch (err) {
        throw duplicateOrganizationError(err) ?? err;
      }

      const user = await User.findById(created.adminUserId);
      await auth.sendAccountSetup(user!, created.organization.razonSocial, startedAt);
      return { email: admin.email };
    },
  };
}

export type Signup = ReturnType<typeof createSignup>;
