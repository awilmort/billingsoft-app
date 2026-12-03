import type { Request } from 'express';
import type { Types } from 'mongoose';

/**
 * Who or what asked for something, as the records of it name them: `user:<id>`, `apiClient:<id>`
 * or `system:<job name>`. The same string is stored on signing events, submissions, annulments and
 * audit records.
 */
export const userActor = (userId: Types.ObjectId): string => `user:${String(userId)}`;
export const apiClientActor = (apiClientId: Types.ObjectId): string =>
  `apiClient:${String(apiClientId)}`;

/**
 * Who a request acts as: the dashboard's user, or the public API's key — which is also whose a
 * request of the embeddable component is, since the key created its session.
 */
export type Principal = { userId: Types.ObjectId } | { apiClientId: Types.ObjectId };

/** The principal of a request to a route both front doors serve. */
export function requestPrincipal(req: Request): Principal {
  if (req.apiClient) return { apiClientId: req.apiClient._id };
  if (req.embed) return { apiClientId: req.embed.apiClientId };
  if (req.user) return { userId: req.user.userId };
  throw new Error('A request reached a principal-aware route without being authenticated');
}

export const principalActor = (principal: Principal): string =>
  'apiClientId' in principal ? apiClientActor(principal.apiClientId) : userActor(principal.userId);

export const requestActor = (req: Request): string => principalActor(requestPrincipal(req));
