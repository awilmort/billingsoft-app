import {
  changePasswordRequestSchema,
  PARTNER_PLAN_ID,
  type ChangePasswordRequest,
  type MeResponse,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import { currentPasswordRateLimit } from '../../middleware/rateLimit';
import { requireAuth } from '../../middleware/session';
import { validateBody } from '../../middleware/validate';
import {
  findActiveMembership,
  listUserOrganizations,
  type OrganizationDocument,
} from '../../tenancy/organizationResolution';
import { runWithTenant } from '../../tenancy/tenantContext';
import type { AuthService } from '../auth/auth.service';
import { includesApiAccess } from '../organizations/apiAccess';
import { documentDefaultsOf } from '../organizations/documentDefaults';
import { membershipPermissions } from '../roles/permissions';
import { Role } from '../roles/role.model';
import { rotateSession, setSessionCookie } from '../sessions/session.service';
import { User } from '../users/user.model';

const organizationRef = (organization: OrganizationDocument) => ({
  id: String(organization._id),
  razonSocial: organization.razonSocial,
  rnc: organization.rnc,
});

/**
 * The session's active Organization with the user's role and permissions there, or null when the
 * session names none or one the user can no longer act for.
 */
async function activeOrganization(
  userId: Types.ObjectId,
  activeOrganizationId: Types.ObjectId | null,
  organizations: OrganizationDocument[],
): Promise<MeResponse['activeOrganization']> {
  const organization =
    activeOrganizationId && organizations.find((org) => org._id.equals(activeOrganizationId));
  const membership = organization && (await findActiveMembership(userId, organization._id));
  if (!organization || !membership) return null;

  const role = await runWithTenant(organization._id, () => Role.findById(membership.roleId));
  return {
    ...organizationRef(organization),
    role: role && { name: role.name, isSystem: role.isSystem },
    isOrgOwner: membership.isOrgOwner,
    permissions: membershipPermissions(membership, role),
    defaultTax: organization.defaultTax,
    ...documentDefaultsOf(organization),
    isPartner: organization.plan === PARTNER_PLAN_ID,
    apiAccess: includesApiAccess(organization),
  };
}

/** `/api/me/*`: the signed-in user's own account. */
export function meRouter(auth: AuthService): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const { userId, activeOrganizationId } = req.user!;
    const user = await User.findById(userId);
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Inicie sesión para continuar.');

    const organizations = await listUserOrganizations(userId);
    const body: MeResponse = {
      user: {
        id: String(user._id),
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerifiedAt !== null,
        totpEnabled: user.totpEnabledAt !== null,
      },
      organizations: organizations.map(organizationRef),
      activeOrganization: await activeOrganization(userId, activeOrganizationId, organizations),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.put(
    '/password',
    validateBody(changePasswordRequestSchema),
    currentPasswordRateLimit(),
    async (req, res) => {
      const { currentPassword, newPassword } = req.body as ChangePasswordRequest;
      const session = req.authSession!;
      await auth.changePassword(req.user!.userId, session, currentPassword, newPassword);

      // A privilege change: the token that made it is replaced too.
      setSessionCookie(res, await rotateSession(session), session);
      res.status(204).end();
    },
  );

  return router;
}
