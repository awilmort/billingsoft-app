import type { RequestHandler } from 'express';
import type { HydratedDocument, Types } from 'mongoose';
import { AppError } from '../lib/errors';
import { hashToken } from '../lib/token';
import { ApiClient, type ApiClientAttributes } from '../modules/apiClients/apiClient.model';
import {
  OrganizationMembership,
  type MembershipAttributes,
} from '../modules/memberships/membership.model';
import {
  Organization,
  type OrganizationAttributes,
} from '../modules/organizations/organization.model';
import { runWithTenant } from './tenantContext';

export type MembershipDocument = HydratedDocument<MembershipAttributes>;
export type OrganizationDocument = HydratedDocument<OrganizationAttributes>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express' documented augmentation point
  namespace Express {
    interface Request {
      /** The active membership, set once `tenantFromSession` has resolved it. */
      membership?: MembershipDocument;
      /** The API key presented, set once `tenantFromApiKey` has resolved it. */
      apiClient?: HydratedDocument<ApiClientAttributes>;
    }
  }
}

/**
 * The user's active membership in an active Organization, or null. Looked up on every request
 * (never cached in the session) so a removed membership or deactivated Organization cuts access on
 * the user's very next request.
 */
export async function findActiveMembership(
  userId: Types.ObjectId,
  organizationId: Types.ObjectId,
): Promise<MembershipDocument | null> {
  const [membership, organizationIsActive] = await Promise.all([
    OrganizationMembership.findOne({ userId, organizationId, isActive: true }),
    Organization.exists({ _id: organizationId, isActive: true }),
  ]);
  return membership && organizationIsActive ? membership : null;
}

/**
 * The active Organizations `userId` holds an active membership in, by name: who they can act for
 * (login's automatic selection, the org-switcher's list).
 */
export async function listUserOrganizations(
  userId: Types.ObjectId,
): Promise<OrganizationDocument[]> {
  const memberships = await OrganizationMembership.find(
    { userId, isActive: true },
    { organizationId: 1 },
  );
  return Organization.find({
    _id: { $in: memberships.map((membership) => membership.organizationId) },
    isActive: true,
  }).sort({ razonSocial: 1 });
}

/**
 * Dashboard front door (BILLINGSOFT_ARCHITECTURE.md §5.1): scopes the rest of the request to the
 * session's active Organization, after confirming the user still holds an active membership there.
 */
export const tenantFromSession: RequestHandler = async (req, _res, next) => {
  const user = req.user;
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Inicie sesión para continuar.');
  if (!user.activeOrganizationId) {
    throw new AppError(403, 'FORBIDDEN', 'Seleccione una organización para continuar.');
  }

  const membership = await findActiveMembership(user.userId, user.activeOrganizationId);
  if (!membership) {
    throw new AppError(403, 'FORBIDDEN', 'No tiene acceso a esta organización.');
  }

  req.membership = membership;
  await runWithTenant(user.activeOrganizationId, () => next());
};

const BEARER_PREFIX = 'Bearer ';

/** `lastUsedAt` is refreshed at most this often: it is for people to see, not to count requests. */
const LAST_USED_GRANULARITY_MS = 60_000;

/**
 * Integrator front door (BILLINGSOFT_ARCHITECTURE.md §6.2): scopes the rest of the request to the
 * Organization whose active API key is presented as `Authorization: Bearer <key>`, and records the
 * key on the request. A revoked key, or one of an inactive Organization, is refused at once.
 */
export const tenantFromApiKey: RequestHandler = async (req, _res, next) => {
  const header = req.get('Authorization');
  const key = header?.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length).trim() : '';
  if (!key) throw new AppError(401, 'UNAUTHENTICATED', 'Missing API key.');

  const client = await ApiClient.findOne({ keyHash: hashToken(key), isActive: true });
  if (!client) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid API key.');

  if (!(await Organization.exists({ _id: client.organizationId, isActive: true }))) {
    throw new AppError(403, 'FORBIDDEN', 'This organization is not active.');
  }

  const now = Date.now();
  if (!client.lastUsedAt || now - client.lastUsedAt.getTime() > LAST_USED_GRANULARITY_MS) {
    await ApiClient.updateOne({ _id: client._id }, { lastUsedAt: new Date(now) });
  }
  req.apiClient = client;
  await runWithTenant(client.organizationId, () => next());
};
