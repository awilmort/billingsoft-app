import { z } from 'zod';

/**
 * Every permission a Role can grant (BILLINGSOFT_ARCHITECTURE.md §5.3). The backend checks these
 * names and the frontend hides what the backend would refuse, so both read them from here. Roles
 * store them as free-form strings: a name removed from this list simply stops granting anything.
 */
export const PERMISSIONS = [
  /** Master permission: grants every other one. */
  'billing.access',
  'billing.invoices.view',
  'billing.invoices.manage',
  'billing.invoices.void',
  'billing.customers.manage',
  /** Seeing the documents other issuers sent the Organization. */
  'billing.received.view',
  /** Approving or rejecting them (commercial approval), in the Organization's name. */
  'billing.received.decide',
  /** Recording the e-NCF ranges DGII authorized the Organization. */
  'billing.sequences.manage',
  /** Sensitive: uploading or rotating the Organization's signing certificate. */
  'billing.certificates.manage',
  /** Running the Organization's DGII certification as an e-CF issuer: signing DGII's files, sending its test sets. */
  'billing.certification.manage',
  'billing.reports.view',
  /** Declaring, ending and regularizing a notified contingency (paper documents). */
  'billing.contingency.manage',
  /** Issuing and revoking API keys, and setting the webhook (implementation plan 11). */
  'billing.api.manage',
  /** Editing the Organization's business details and defaults. */
  'billing.settings.manage',
  /** Seeing the Organization's plan and usage, and changing the plan. */
  'billing.subscription.manage',
  /** Managing the Organization's users and their memberships. */
  'billing.users',
  /** Managing the Organization's roles. */
  'billing.roles',
] as const;

export const permissionSchema = z.enum(PERMISSIONS);

export type Permission = z.infer<typeof permissionSchema>;

export const MASTER_PERMISSION = 'billing.access' satisfies Permission;

/**
 * The permissions a role actually grants: all of them for the master permission, otherwise the
 * granted names this catalog still knows, in catalog order.
 */
export function effectivePermissions(granted: readonly string[]): Permission[] {
  if (granted.includes(MASTER_PERMISSION)) return [...PERMISSIONS];
  return PERMISSIONS.filter((permission) => granted.includes(permission));
}

/** `GET /api/permissions` — the full catalog, which the role editor renders its choices from. */
export const permissionCatalogResponseSchema = z.object({
  permissions: z.array(permissionSchema),
});
export type PermissionCatalogResponse = z.infer<typeof permissionCatalogResponseSchema>;
