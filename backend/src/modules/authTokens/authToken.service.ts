import type { Types } from 'mongoose';
import { generateToken, hashToken } from '../../lib/token';
import { AuthToken, type AuthTokenPurpose } from './authToken.model';

const MINUTE = 60_000;

/** How long an emailed link works. */
export const AUTH_TOKEN_TTL_MS: Readonly<Record<AuthTokenPurpose, number>> = {
  password_reset: 10 * MINUTE,
  email_verification: 24 * 60 * MINUTE,
  /** Long enough for an invitation to wait in an inbox over a weekend. */
  account_setup: 72 * 60 * MINUTE,
};

/**
 * Issues a token for an emailed link and returns it (only its hash is stored). Any earlier unused
 * token for the same user and purpose stops working: only the newest link is valid.
 */
export async function issueAuthToken(
  userId: Types.ObjectId,
  purpose: AuthTokenPurpose,
  now: Date,
): Promise<string> {
  await revokeAuthTokens(userId, purpose);
  const token = generateToken();
  await AuthToken.create({
    userId,
    purpose,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + AUTH_TOKEN_TTL_MS[purpose]),
  });
  return token;
}

/**
 * Marks a token used and returns its user, or null when it is unknown, expired, already used or for
 * another purpose. One atomic update: two simultaneous uses cannot both succeed.
 */
export async function consumeAuthToken(
  token: string,
  purpose: AuthTokenPurpose,
  now: Date,
): Promise<Types.ObjectId | null> {
  const consumed = await AuthToken.findOneAndUpdate(
    { tokenHash: hashToken(token), purpose, usedAt: null, expiresAt: { $gt: now } },
    { usedAt: now },
  );
  return consumed?.userId ?? null;
}

/** Invalidates every outstanding token of a user for `purpose`. */
export async function revokeAuthTokens(
  userId: Types.ObjectId,
  purpose: AuthTokenPurpose,
): Promise<void> {
  await AuthToken.deleteMany({ userId, purpose, usedAt: null });
}
