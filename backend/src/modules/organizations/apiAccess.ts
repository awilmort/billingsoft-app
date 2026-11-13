import { PARTNER_PLAN_ID, planIncludesApi, type PlanId } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from './organization.model';

/** Whether the plan is a partner's: the one that provisions Organizations for its own customers. */
export const isPartnerPlan = (plan: PlanId): boolean => plan === PARTNER_PLAN_ID;

/**
 * Whether the Organization may use the public API (keys, `/v1`, the webhook): Pro, Max, the partner
 * plan and custom plans include it (`planIncludesApi`), Esencial does not. A partner's customer
 * never does, whatever its plan: it certifies in BillingSoft and nothing else, and its partner acts
 * for it with the partner's own key (BILLINGSOFT_ARCHITECTURE.md §6.4).
 */
export const includesApiAccess = (organization: { plan: PlanId; partnerId?: unknown }): boolean =>
  !organization.partnerId && planIncludesApi(organization.plan);

/** Refuses the dashboard's API-key and webhook routes to an Organization without API access. */
export const requireApiAccess: RequestHandler = async (_req, _res, next) => {
  const organization = await Organization.findById(currentOrganizationId('Checking API access'));
  if (!organization || !includesApiAccess(organization)) {
    throw new AppError(403, 'FORBIDDEN', 'Su plan no incluye acceso por API.');
  }
  next();
};
