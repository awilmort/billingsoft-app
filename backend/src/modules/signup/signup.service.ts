import { TRIAL_DAYS, type ParsedSignupRequest, type SignupResponse } from '@billingsoft/shared';
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import type { AuthService } from '../auth/auth.service';
import { duplicateOrganizationError, provisionOrganization } from '../organizations/provisioning';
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
    async signUp({
      admin,
      plan,
      billingInterval,
      ...business
    }: ParsedSignupRequest): Promise<SignupResponse> {
      if (await User.exists({ email: admin.email })) {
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
