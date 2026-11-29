import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import type { OrganizationAttributes } from './organization.model';

/** What a custom contract agrees (shared `plans.ts`, "Custom plans"). */
export interface CustomContractTerms {
  /** Monthly transactions it includes. */
  transactions: number;
  /** What it costs per month, in pesos before ITBIS. */
  monthlyPrice: number;
}

/** Whether the Organization is on a custom plan under a contract (not one quoted with no terms). */
export const isOnContract = (
  organization: Pick<OrganizationAttributes, 'plan' | 'contract'>,
): boolean => organization.plan === 'custom' && organization.contract?.transactions !== undefined;

/**
 * Puts `organization` on a custom plan under `terms`, from `now`, and answers whether that changed
 * anything. The caller saves it. Like any new plan, a contract starts a new cycle: it is charged in
 * full from `now`, and every month on that day after. A request it had made for a custom plan is
 * answered by this, so it is cleared.
 */
export function startCustomContract(
  organization: OrganizationDocument,
  terms: CustomContractTerms,
  now: Date,
): boolean {
  const current = organization.plan === 'custom' ? organization.contract : undefined;
  if (current?.transactions === terms.transactions && current.monthlyPrice === terms.monthlyPrice) {
    return false;
  }
  organization.set('plan', 'custom');
  organization.set('contract', { ...terms, startedAt: now });
  organization.set('customPlanRequest', undefined);
  return true;
}
