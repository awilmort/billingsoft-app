import type { Model, Types } from 'mongoose';

/**
 * Account lockout after repeated wrong credentials (BILLINGSOFT_ARCHITECTURE.md §5.2), shared by
 * dashboard users and platform operators: both schemas include `lockoutFields`.
 */

/** Wrong credentials in a row that lock an account. */
export const MAX_FAILED_LOGINS = 5;
/** The first lock lasts 15 minutes; each further lock without a successful login doubles it… */
export const BASE_LOCK_MS = 15 * 60 * 1000;
/** …up to 15 min × 2⁴ = 4 hours. */
const MAX_LOCK_DOUBLINGS = 4;

export const lockoutFields = {
  /** Consecutive wrong credentials since the last success or lock. */
  failedLoginCount: { type: Number, required: true, default: 0 },
  lockedUntil: { type: Date, default: null },
  /** Locks since the last successful login: each one lasts twice as long as the previous. */
  lockoutCount: { type: Number, required: true, default: 0 },
} as const;

interface LockoutState {
  failedLoginCount: number;
  lockedUntil?: Date | null;
  lockoutCount: number;
}

/** The account models that carry `lockoutFields`. */
export type LockableModel = Model<LockoutState>;

export function isLocked(account: Pick<LockoutState, 'lockedUntil'>, now: Date): boolean {
  return !!account.lockedUntil && account.lockedUntil > now;
}

/**
 * Counts a wrong credential. The increment is atomic, and so is the lock: of several simultaneous
 * failures reaching the limit, exactly one locks the account (the conditional update resets the
 * counter, so the others no longer match).
 */
export async function registerFailedLogin(
  model: LockableModel,
  accountId: Types.ObjectId,
  now: Date,
): Promise<void> {
  const account = await model.findOneAndUpdate(
    { _id: accountId },
    { $inc: { failedLoginCount: 1 } },
    { returnDocument: 'after' },
  );
  if (!account || account.failedLoginCount < MAX_FAILED_LOGINS) return;

  const lockMs = BASE_LOCK_MS * 2 ** Math.min(account.lockoutCount, MAX_LOCK_DOUBLINGS);
  await model.updateOne(
    { _id: accountId, failedLoginCount: { $gte: MAX_FAILED_LOGINS } },
    {
      $set: { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + lockMs) },
      $inc: { lockoutCount: 1 },
    },
  );
}

/** Forgets earlier failures and locks, after a successful login or a password reset. */
export async function clearFailedLogins(
  model: LockableModel,
  accountId: Types.ObjectId,
): Promise<void> {
  await model.updateOne(
    { _id: accountId },
    { $set: { failedLoginCount: 0, lockoutCount: 0, lockedUntil: null } },
  );
}
