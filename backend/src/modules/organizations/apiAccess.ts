import type { PlanId } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from './organization.model';

/**
 * Whether the Organization may use the public API (keys, `/v1`, the webhook). Esencial, Pro and Max
 * do not include it — it is another way of using BillingSoft, not yet offered — so only partners,
 * whose arrangement is their own, and Custom plans, which are quoted, have it.
 */
export const includesApiAccess = (organization: { isPartner: boolean; plan: PlanId }): boolean =>
  organization.isPartner || organization.plan === 'custom';

/** Refuses the dashboard's API-key and webhook routes to an Organization without API access. */
export const requireApiAccess: RequestHandler = async (_req, _res, next) => {
  const organization = await Organization.findById(currentOrganizationId('Checking API access'));
  if (!organization || !includesApiAccess(organization)) {
    throw new AppError(403, 'FORBIDDEN', 'Su plan no incluye acceso por API.');
  }
  next();
};
