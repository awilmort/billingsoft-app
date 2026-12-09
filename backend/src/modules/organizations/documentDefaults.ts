import type { Adjustment } from '@billingsoft/shared';
import type { OrganizationAttributes } from './organization.model';

/** What the dashboard's invoice form starts from, as the Organization set it (Settings). */
export interface DocumentDefaults {
  pricesIncludeTax: boolean;
  legalTip: boolean;
  fees: Adjustment[];
}

export const documentDefaultsOf = (
  organization: Pick<OrganizationAttributes, 'pricesIncludeTax' | 'legalTip' | 'fees'>,
): DocumentDefaults => ({
  pricesIncludeTax: organization.pricesIncludeTax,
  legalTip: organization.legalTip,
  fees: organization.fees.map(({ kind, description, tax, mode, value }) => ({
    kind,
    description,
    tax,
    mode,
    value,
  })),
});
