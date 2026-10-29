import type { DgiiEnvironment } from '@billingsoft/shared';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from './organization.model';

/** The DGII environment the current tenant's Organization is certified against. */
export async function currentEnvironment(): Promise<DgiiEnvironment> {
  const organizationId = currentOrganizationId('Reading the Organization’s DGII environment');
  const organization = await Organization.findById(organizationId).select('ambiente');
  if (!organization) throw new Error(`Organization ${String(organizationId)} not found`);
  return organization.ambiente;
}
