import type { PlanDiscount } from '@billingsoft/shared';
import type { OrganizationAttributes } from './organization.model';

/** The discount an Organization was granted on its plan's price, as the API states it. */
export const planDiscountOf = (
  organization: Pick<OrganizationAttributes, 'discount'>,
): PlanDiscount | undefined =>
  organization.discount
    ? { kind: organization.discount.kind, value: organization.discount.value }
    : undefined;
