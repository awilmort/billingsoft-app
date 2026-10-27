import type { Model, Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import { verifyPassword } from '../../lib/password';
import type { SecretBox } from '../../lib/secretBox';
import { generateTotpSecret, matchTotp, totpProvisioningUri } from '../../lib/totp';

/**
 * Two-step verification with an authenticator app (TOTP), optional for every account: dashboard
 * users and platform operators sign in with their password alone until they turn it on, and with
 * password and code from then on. Both account schemas include `twoFactorFields`. Secrets are stored
 * sealed (TOTP_ENCRYPTION_KEY), so a database copy alone cannot generate codes.
 */
export const twoFactorFields = {
  /** The sealed secret in use; set only once enrollment is confirmed. */
  totpSecret: { type: String, default: null, select: false },
  /** A sealed secret being enrolled, until a code from it confirms the app has it. */
  totpPendingSecret: { type: String, default: null, select: false },
  /** When two-step verification was turned on; null while it is off. */
  totpEnabledAt: { type: Date, default: null },
  /** The last TOTP step accepted: a code for it or an earlier step is never accepted again. */
  totpLastUsedStep: { type: Number, required: true, default: 0, select: false },
} as const;

/** The hidden fields a login needs to check the second factor. */
export const TWO_FACTOR_LOGIN_FIELDS = '+totpSecret +totpLastUsedStep';

interface TwoFactorState {
  totpSecret?: string | null;
  totpPendingSecret?: string | null;
  totpEnabledAt?: Date | null;
  totpLastUsedStep: number;
}

/** The account models that carry `twoFactorFields`. */
export type TwoFactorModel = Model<TwoFactorState & { passwordHash?: string | null }>;

export type SecondFactor = 'not_enrolled' | 'missing' | 'accepted' | 'rejected';

const invalidCode = () =>
  new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
    code: 'El código no es correcto. Use el que muestra su aplicación ahora.',
  });

/**
 * Checks the second factor of an account whose password was just verified. A code is accepted at
 * most once: its step is claimed atomically, so of two logins presenting it, one wins.
 */
export async function checkSecondFactor(
  model: TwoFactorModel,
  account: { _id: Types.ObjectId } & TwoFactorState,
  code: string | undefined,
  now: Date,
  totpSecrets: SecretBox,
): Promise<SecondFactor> {
  if (!account.totpEnabledAt || !account.totpSecret) return 'not_enrolled';
  if (!code) return 'missing';

  const step = matchTotp(
    totpSecrets.decrypt(account.totpSecret),
    code,
    now,
    account.totpLastUsedStep,
  );
  if (step === null) return 'rejected';
  const claimed = await model.updateOne(
    { _id: account._id, totpLastUsedStep: { $lt: step } },
    { $set: { totpLastUsedStep: step } },
  );
  return claimed.modifiedCount === 1 ? 'accepted' : 'rejected';
}

/** Turning two-step verification on and off, for any account model. */
export function createTwoFactorService(totpSecrets: SecretBox) {
  return {
    /**
     * Starts enrolling: a new secret, kept pending — nothing changes for the account until
     * `confirm`. Starting again replaces the pending secret. Refused while it is already on.
     */
    async begin(model: TwoFactorModel, accountId: Types.ObjectId, accountName: string) {
      const secret = generateTotpSecret();
      const started = await model.updateOne(
        { _id: accountId, totpEnabledAt: null },
        { $set: { totpPendingSecret: totpSecrets.encrypt(secret) } },
      );
      if (started.matchedCount === 0) {
        throw new AppError(409, 'CONFLICT', 'La verificación en dos pasos ya está activada.');
      }
      return { secret, uri: totpProvisioningUri(secret, accountName) };
    },

    /** Turns it on once `code` proves the authenticator app holds the pending secret. */
    async confirm(model: TwoFactorModel, accountId: Types.ObjectId, code: string, now: Date) {
      const account = await model
        .findById(accountId)
        .select('+totpPendingSecret +totpLastUsedStep');
      if (!account?.totpPendingSecret || account.totpEnabledAt) {
        throw new AppError(409, 'CONFLICT', 'Inicie la activación de nuevo.');
      }
      const secret = totpSecrets.decrypt(account.totpPendingSecret);
      const step = matchTotp(secret, code, now, account.totpLastUsedStep);
      if (step === null) throw invalidCode();

      await model.updateOne(
        { _id: accountId, totpEnabledAt: null },
        {
          $set: {
            totpSecret: account.totpPendingSecret,
            totpPendingSecret: null,
            totpEnabledAt: now,
            totpLastUsedStep: step,
          },
        },
      );
    },

    /**
     * Turns it off. The current password is required, so a session left open on someone else's
     * screen cannot remove the second factor.
     */
    async disable(model: TwoFactorModel, accountId: Types.ObjectId, password: string) {
      const account = await model.findById(accountId).select('+passwordHash');
      if (!account?.passwordHash || !(await verifyPassword(account.passwordHash, password))) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
          password: 'La contraseña no es correcta.',
        });
      }
      await model.updateOne(
        { _id: accountId },
        { $set: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null } },
      );
    },
  };
}

export type TwoFactorService = ReturnType<typeof createTwoFactorService>;
