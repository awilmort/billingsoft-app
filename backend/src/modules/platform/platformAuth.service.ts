import type { Logger } from '../../lib/logger';
import type { SecretBox } from '../../lib/secretBox';
import { verifyCredentials } from '../auth/credentials';
import { TWO_FACTOR_LOGIN_FIELDS } from '../auth/twoFactor';
import { createPlatformSession } from '../sessions/session.service';
import { recordPlatformAudit } from './platformAudit';
import { PlatformUser } from './platformUser.model';

export interface PlatformAuthDependencies {
  logger: Logger;
  /** Opens sealed TOTP secrets, for operators who turned on two-step verification. */
  totpSecrets: SecretBox;
}

/** Platform operators' sign-in (BILLINGSOFT_ARCHITECTURE.md §5.4): the same rules as users'. */
export function createPlatformAuthService({ logger, totpSecrets }: PlatformAuthDependencies) {
  return {
    /**
     * Opens an admin-console session once the credentials check out (credentials.ts: the password,
     * and the TOTP code if the operator turned two-step verification on). Audit-logged.
     */
    async login(email: string, password: string, totpCode: string | undefined, now: Date) {
      const operator = await PlatformUser.findOne({ email }).select(
        `+passwordHash ${TWO_FACTOR_LOGIN_FIELDS}`,
      );
      await verifyCredentials(PlatformUser, operator, password, totpCode, now, {
        totpSecrets,
        logger,
        logFields: { platformUserId: String(operator?._id) },
      });

      const created = await createPlatformSession(operator!._id, now);
      await recordPlatformAudit({ actorId: operator!._id, action: 'platform.login' }, logger);
      return created;
    },
  };
}

export type PlatformAuthService = ReturnType<typeof createPlatformAuthService>;
