import type { CookieOptions, Response } from 'express';
import type { HydratedDocument, Types } from 'mongoose';
import { generateToken, hashToken } from '../../lib/token';
import { Session, type SessionAttributes, type SessionSurface } from './session.model';

/**
 * Host-only (`__Host-` forbids a Domain attribute and requires Secure + Path=/), so the dashboard's
 * session is never sent to the admin console's host or any other (BILLINGSOFT_ARCHITECTURE.md §5.2).
 */
export const SESSION_COOKIE = '__Host-bs_session';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * How long sessions last, per surface (BILLINGSOFT_ARCHITECTURE.md §5.2): a dashboard user is signed
 * out after a week without use and after 30 days regardless; an operator, whose session reaches
 * every Organization, after 12 hours regardless of use.
 */
export const SESSION_TTLS: Readonly<
  Record<SessionSurface, { idleMs: number; absoluteMs: number }>
> = {
  tenant: { idleMs: 7 * DAY, absoluteMs: 30 * DAY },
  platform: { idleMs: 12 * HOUR, absoluteMs: 12 * HOUR },
};

/** The idle expiry is pushed forward at most this often, not on every request. */
const IDLE_REFRESH_INTERVAL_MS = HOUR;

export type SessionDocument = HydratedDocument<SessionAttributes>;

function minDate(a: Date, b: Date): Date {
  return a <= b ? a : b;
}

type Principal = { userId: Types.ObjectId } | { platformUserId: Types.ObjectId };

/** Opens a session on `surface` and returns its token, which exists only in the cookie from here on. */
async function openSession(
  surface: SessionSurface,
  principal: Principal,
  activeOrganizationId: Types.ObjectId | null,
  now: Date,
): Promise<{ token: string; session: SessionDocument }> {
  const { idleMs, absoluteMs } = SESSION_TTLS[surface];
  const token = generateToken();
  const absoluteExpiresAt = new Date(now.getTime() + absoluteMs);
  const session = await Session.create({
    tokenHash: hashToken(token),
    surface,
    ...principal,
    activeOrganizationId,
    idleExpiresAt: minDate(new Date(now.getTime() + idleMs), absoluteExpiresAt),
    absoluteExpiresAt,
  });
  return { token, session };
}

/** A dashboard session for `userId`, acting for `activeOrganizationId` (null until picked). */
export function createUserSession(
  userId: Types.ObjectId,
  activeOrganizationId: Types.ObjectId | null,
  now: Date,
) {
  return openSession('tenant', { userId }, activeOrganizationId, now);
}

/** An admin-console session for the operator `platformUserId`. */
export function createPlatformSession(platformUserId: Types.ObjectId, now: Date) {
  return openSession('platform', { platformUserId }, null, now);
}

/** The unexpired session of `surface` that `token` opens, or null. */
export function findActiveSession(
  token: string,
  surface: SessionSurface,
  now: Date,
): Promise<SessionDocument | null> {
  return Session.findOne({
    tokenHash: hashToken(token),
    surface,
    idleExpiresAt: { $gt: now },
    absoluteExpiresAt: { $gt: now },
  });
}

/** Slides the idle expiry forward on use — at most once an hour, never past the absolute expiry. */
export async function touchSession(session: SessionDocument, now: Date): Promise<void> {
  const refreshed = minDate(
    new Date(now.getTime() + SESSION_TTLS[session.surface].idleMs),
    session.absoluteExpiresAt,
  );
  if (refreshed.getTime() - session.idleExpiresAt.getTime() < IDLE_REFRESH_INTERVAL_MS) return;
  session.idleExpiresAt = refreshed;
  await session.save();
}

/**
 * Gives a session a new token (on privilege changes), so a token captured before the change stops
 * working. Returns the new token.
 */
export async function rotateSession(session: SessionDocument): Promise<string> {
  const token = generateToken();
  session.tokenHash = hashToken(token);
  await session.save();
  return token;
}

export async function deleteSession(sessionId: Types.ObjectId): Promise<void> {
  await Session.deleteOne({ _id: sessionId });
}

/** Ends every dashboard session of a user except `keepSessionId` (the one that made the change), if given. */
export async function revokeUserSessions(
  userId: Types.ObjectId,
  keepSessionId?: Types.ObjectId,
): Promise<void> {
  await Session.deleteMany({ userId, ...(keepSessionId && { _id: { $ne: keepSessionId } }) });
}

/**
 * Ends every other session of `session`'s principal, on the same surface, after a security change
 * (two-step verification turned on): only the session that made the change stays open.
 */
export async function revokeOtherSessions(session: SessionDocument): Promise<void> {
  await Session.deleteMany({
    _id: { $ne: session._id },
    surface: session.surface,
    ...(session.surface === 'tenant'
      ? { userId: session.userId }
      : { platformUserId: session.platformUserId }),
  });
}

function cookieOptions(session: SessionDocument): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    expires: session.absoluteExpiresAt,
  };
}

export function setSessionCookie(res: Response, token: string, session: SessionDocument): void {
  res.cookie(SESSION_COOKIE, token, cookieOptions(session));
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
}
