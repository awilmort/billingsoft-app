import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * A named set of permissions within one Organization (BILLINGSOFT_ARCHITECTURE.md §5.3). Granted to
 * a user through their `OrganizationMembership.roleId`, so one user can hold a different role in
 * each Organization. `permissions` are free-form names from the shared catalog (`PERMISSIONS`):
 * names the catalog no longer knows grant nothing. System roles are seeded when an Organization is
 * provisioned.
 */
const roleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    permissions: { type: [String], required: true, default: [] },
    isSystem: { type: Boolean, required: true, default: false },
  },
  { timestamps: true },
);

roleSchema.plugin(tenantScopedPlugin);
roleSchema.index({ organizationId: 1, name: 1 }, { unique: true });

export type RoleAttributes = InferSchemaType<typeof roleSchema> & TenantOwned;

export const Role = model<RoleAttributes>('Role', roleSchema);

/** The roles every new Organization starts with (implementation plan 1.4). */
export const SYSTEM_ROLES = {
  /** Everything: the master permission. The first admin's membership also owns the Organization. */
  admin: { name: 'admin', permissions: ['billing.access'] },
  /** Read-only: sees documents (issued and received) and reports, changes nothing. */
  staff: {
    name: 'staff',
    permissions: ['billing.invoices.view', 'billing.received.view', 'billing.reports.view'],
  },
  /**
   * What a partner's customer may do in BillingSoft, and nothing more (§6.4): upload its digital
   * certificate and complete its DGII certification. The partner issues and manages everything
   * else through the API. It is the only role such an Organization is provisioned with, and it
   * grants neither users nor roles, so nobody in it can widen what it may do.
   */
  certifier: {
    name: 'certifier',
    permissions: ['billing.certificates.manage', 'billing.certification.manage'],
  },
} as const;
