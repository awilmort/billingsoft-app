import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { verifyAgainstDummy, verifyPassword } from '../../lib/password';
import type { SecretBox } from '../../lib/secretBox';
import { clearFailedLogins, isLocked, registerFailedLogin, type LockableModel } from './lockout';
import { checkSecondFactor, type TwoFactorModel } from './twoFactor';

export const invalidCredentials = () =>
  new AppError(401, 'UNAUTHENTICATED', 'Correo o contraseña incorrectos.');

const accountLocked = () =>
  new AppError(429, 'RATE_LIMITED', 'Demasiados intentos fallidos. Intente de nuevo más tarde.');

const totpRequired = () =>
  new AppError(401, 'TOTP_REQUIRED', 'Ingrese el código de su aplicación de autenticación.');

const wrongTotp = () =>
  new AppError(401, 'UNAUTHENTICATED', 'El código de verificación no es correcto.');

/** An account as a login loads it: with its password hash and two-factor fields selected. */
export interface CredentialAccount {
  _id: Types.ObjectId;
  isActive: boolean;
  passwordHash?: string | null;
  lockedUntil?: Date | null;
  totpSecret?: string | null;
  totpEnabledAt?: Date | null;
  totpLastUsedStep: number;
}

export interface CredentialCheck {
  totpSecrets: SecretBox;
  logger: Logger;
  /** Names the account in the log line of a failure, e.g. `{ userId }`. */
  logFields: Record<string, string>;
}

/**
 * Checks a login's credentials against `account` (null when no account has that email), shared by
 * dashboard users and platform operators (BILLINGSOFT_ARCHITECTURE.md §5.2):
 *
 * - an unknown, deactivated or password-less account and a wrong password get the same answer, in
 *   the same time (a dummy hash is verified when there is no real one);
 * - a locked account is refused before its password is checked;
 * - with two-step verification on, a right password without a code is answered `TOTP_REQUIRED`
 *   (not a failure: the form now asks for the code), and a wrong code counts as a failure.
 *
 * Throws on any refusal; returns once the account may open a session.
 */
export async function verifyCredentials(
  model: LockableModel & TwoFactorModel,
  account: CredentialAccount | null,
  password: string,
  totpCode: string | undefined,
  now: Date,
  { totpSecrets, logger, logFields }: CredentialCheck,
): Promise<void> {
  if (!account?.isActive || !account.passwordHash) {
    await verifyAgainstDummy(password);
    throw invalidCredentials();
  }
  if (isLocked(account, now)) throw accountLocked();

  if (!(await verifyPassword(account.passwordHash, password))) {
    await registerFailedLogin(model, account._id, now);
    logger.info({ audit: 'login_failed', reason: 'password', ...logFields }, 'Login failed');
    throw invalidCredentials();
  }

  const secondFactor = await checkSecondFactor(model, account, totpCode, now, totpSecrets);
  if (secondFactor === 'missing') throw totpRequired();
  if (secondFactor === 'rejected') {
    await registerFailedLogin(model, account._id, now);
    logger.info({ audit: 'login_failed', reason: 'totp', ...logFields }, 'Login failed');
    throw wrongTotp();
  }

  await clearFailedLogins(model, account._id);
}
