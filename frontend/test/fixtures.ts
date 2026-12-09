import { PERMISSIONS, type MeResponse, type Permission } from '@billingsoft/shared';

export const ALFA = { id: '0123456789abcdef01234567', razonSocial: 'Alfa SRL', rnc: '101000001' };
export const BETA = { id: '0123456789abcdef01234568', razonSocial: 'Beta SRL', rnc: '101000002' };

const USER = { id: 'u1', email: 'ana@example.com', name: 'Ana' };

/** What an Organization sets for new invoices (Settings). */
export type DocumentDefaults = Partial<
  Pick<NonNullable<MeResponse['activeOrganization']>, 'pricesIncludeTax' | 'legalTip' | 'fees'>
>;

/** A `GET /api/me` body: the user acting for `active` (or none) among `organizations`. */
export function meBody({
  organizations = [ALFA],
  active = organizations[0] ?? null,
  permissions = [...PERMISSIONS] as Permission[],
  emailVerified = true,
  totpEnabled = false,
  apiAccess = true,
  role = { name: 'admin', isSystem: true },
  documentDefaults = {},
  isPartner = false,
}: {
  organizations?: (typeof ALFA)[];
  active?: typeof ALFA | null;
  permissions?: Permission[];
  emailVerified?: boolean;
  totpEnabled?: boolean;
  apiAccess?: boolean;
  role?: { name: string; isSystem: boolean };
  /** What the Organization set for new invoices (Settings). */
  documentDefaults?: DocumentDefaults;
  isPartner?: boolean;
} = {}): MeResponse {
  return {
    user: { ...USER, emailVerified, totpEnabled },
    organizations,
    activeOrganization: active && {
      ...active,
      role,
      isOrgOwner: false,
      permissions,
      defaultTax: 'itbis18',
      pricesIncludeTax: false,
      legalTip: false,
      fees: [],
      ...documentDefaults,
      isPartner,
      apiAccess,
    },
  };
}
