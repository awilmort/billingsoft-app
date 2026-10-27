import { effectivePermissions, PERMISSIONS, type Permission } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';
import type { MembershipDocument } from '../../tenancy/organizationResolution';
import { Role, type RoleAttributes } from './role.model';

/**
 * What a membership may do (BILLINGSOFT_ARCHITECTURE.md §5.3): everything for the Organization's
 * owner, otherwise what its role grants (the master permission expanding to everything). A role
 * that no longer exists grants nothing.
 */
export function membershipPermissions(
  membership: Pick<MembershipDocument, 'isOrgOwner'>,
  role: Pick<RoleAttributes, 'permissions'> | null,
): Permission[] {
  if (membership.isOrgOwner) return [...PERMISSIONS];
  return role ? effectivePermissions(role.permissions) : [];
}

/**
 * Loads the membership's role and resolves its permissions. Runs in the membership's tenant
 * context: Role is tenant-scoped, so a role of another Organization is never found.
 */
export async function resolvePermissions(membership: MembershipDocument): Promise<Permission[]> {
  if (membership.isOrgOwner) return membershipPermissions(membership, null);
  return membershipPermissions(membership, await Role.findById(membership.roleId));
}

/**
 * Admits the request only if the active membership grants `permission`, or any of the others
 * given. Mount after `tenantFromSession`, which resolves that membership and the tenant context,
 * both re-checked on every request, so a changed role or membership takes effect immediately.
 */
export function requirePermission(
  permission: Permission,
  ...alternatives: Permission[]
): RequestHandler {
  const admitted = [permission, ...alternatives];
  return async (req, _res, next) => {
    if (!req.membership) {
      throw new Error('requirePermission must be mounted after tenantFromSession');
    }
    const granted = await resolvePermissions(req.membership);
    if (!admitted.some((candidate) => granted.includes(candidate))) {
      throw new AppError(403, 'FORBIDDEN', 'No tiene permiso para realizar esta acción.');
    }
    next();
  };
}
