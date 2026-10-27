import type { RequestHandler } from 'express';
import type { Types } from 'mongoose';
import { AppError } from '../lib/errors';
import { PlatformUser } from '../modules/platform/platformUser.model';
import type { SessionSurface } from '../modules/sessions/session.model';
import {
  clearSessionCookie,
  deleteSession,
  findActiveSession,
  SESSION_COOKIE,
  touchSession,
  type SessionDocument,
} from '../modules/sessions/session.service';
import { User } from '../modules/users/user.model';

/** The signed-in dashboard user, as `loadSession('tenant')` attaches it to the request. */
export interface SessionUser {
  userId: Types.ObjectId;
  /** The Organization the session currently acts for; null until the user picks one. */
  activeOrganizationId: Types.ObjectId | null;
}

/** The signed-in operator, as `loadSession('platform')` attaches it to the request. */
export interface SessionOperator {
  platformUserId: Types.ObjectId;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express' documented augmentation point
  namespace Express {
    interface Request {
      user?: SessionUser;
      operator?: SessionOperator;
      authSession?: SessionDocument;
    }
  }
}

/** Whether the session's principal may still sign in: deactivation ends their sessions. */
async function principalIsActive(session: SessionDocument): Promise<boolean> {
  const principal =
    session.surface === 'tenant'
      ? await User.findById(session.userId, { isActive: 1 })
      : await PlatformUser.findById(session.platformUserId, { isActive: 1 });
  return principal?.isActive === true;
}

/**
 * Resolves the session cookie, if it holds a session of `surface`, into `req.authSession` plus
 * `req.user` (tenant) or `req.operator` (platform) — never the other one, so a dashboard session
 * cannot reach platform routes or vice versa (BILLINGSOFT_ARCHITECTURE.md §5.2). It never rejects —
 * `requireAuth`/`requireOperator` do that — but it does end a session whose principal has been
 * deactivated, so a deactivation takes effect on their very next request.
 */
export function loadSession(surface: SessionSurface, now: () => Date): RequestHandler {
  return async (req, res, next) => {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token === '') {
      next();
      return;
    }

    const at = now();
    const session = await findActiveSession(token, surface, at);
    if (!session || !(await principalIsActive(session))) {
      if (session) await deleteSession(session._id);
      clearSessionCookie(res);
      next();
      return;
    }

    await touchSession(session, at);
    req.authSession = session;
    if (session.surface === 'tenant') {
      req.user = {
        userId: session.userId!,
        activeOrganizationId: session.activeOrganizationId ?? null,
      };
    } else {
      req.operator = { platformUserId: session.platformUserId! };
    }
    next();
  };
}

const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Inicie sesión para continuar.');

/** Dashboard routes: a signed-in user. */
export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.user || !req.authSession) throw unauthenticated();
  next();
};

/** Platform routes: a signed-in operator. */
export const requireOperator: RequestHandler = (req, _res, next) => {
  if (!req.operator || !req.authSession) throw unauthenticated();
  next();
};
