import type { EmbedComponent } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';
import { runWithTenant } from '../../tenancy/tenantContext';
import type { EmbedPrincipal, EmbedSessions } from './embedSessions';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express' documented augmentation point
  namespace Express {
    interface Request {
      /** The embed session presented, set once `tenantFromEmbedToken` has resolved it. */
      embed?: EmbedPrincipal;
    }
  }
}

const BEARER_PREFIX = 'Bearer ';

/**
 * The embeddable component's front door (BILLINGSOFT_ARCHITECTURE.md §6.5): scopes the rest of the
 * request to the Organization of the session whose token is presented as `Authorization: Bearer`,
 * and records the session on the request. A token is no cookie: the component lives in a frame of
 * another site, where cookies are not reliably kept.
 */
export const tenantFromEmbedToken =
  (sessions: Pick<EmbedSessions, 'authenticate'>): RequestHandler =>
  async (req, _res, next) => {
    const header = req.get('Authorization');
    const token = header?.startsWith(BEARER_PREFIX)
      ? header.slice(BEARER_PREFIX.length).trim()
      : '';
    if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Falta la sesión.');
    req.embed = await sessions.authenticate(token);
    await runWithTenant(req.embed.organizationId, () => next());
  };

/** Lets through only a session that was created for `component`: its permissions, in effect. */
export const requireEmbedComponent =
  (component: EmbedComponent): RequestHandler =>
  (req, _res, next) => {
    if (!req.embed?.components.includes(component)) {
      throw new AppError(403, 'FORBIDDEN', 'Esta sesión no permite esta acción.');
    }
    next();
  };
