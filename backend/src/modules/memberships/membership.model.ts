import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * Grants one User access to one Organization with one role (BILLINGSOFT_ARCHITECTURE.md §5.1, §5.3).
 * Global, not tenant-scoped: login lists a user's memberships across Organizations. Every query
 * therefore names `userId` and/or `organizationId` explicitly. Removing access sets `isActive:
 * false`, which takes effect on the user's next request.
 */
const membershipSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    /** The Role this membership grants, in this Organization (roles/role.model.ts). */
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true },
    /** Bypasses role checks — for this Organization only. */
    isOrgOwner: { type: Boolean, required: true, default: false },
    isActive: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

membershipSchema.index({ userId: 1, organizationId: 1 }, { unique: true });

export type MembershipAttributes = InferSchemaType<typeof membershipSchema>;

export const OrganizationMembership = model('OrganizationMembership', membershipSchema);
