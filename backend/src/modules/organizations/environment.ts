import type { DgiiEnvironment } from '@billingsoft/shared';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from './organization.model';

/**
 * The Organizations issuing for real: active, and in DGII's production environment. One still testing
 * or certifying, or a partner's test customer, is in another and has nothing at stake yet.
 */
export const IN_PRODUCTION = { isActive: true, ambiente: 'ecf' } as const;

/** The DGII environment the current tenant's Organization is certified against. */
export async function currentEnvironment(): Promise<DgiiEnvironment> {
  const organizationId = currentOrganizationId('Reading the Organization’s DGII environment');
  const organization = await Organization.findById(organizationId).select('ambiente');
  if (!organization) throw new Error(`Organization ${String(organizationId)} not found`);
  return organization.ambiente;
}
