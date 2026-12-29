import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

export const AUDIT_ACTIONS = [
  'organization.settings_updated',
  'user.invited',
  'invitation.revoked',
  'invitation.accepted',
  'membership.role_changed',
  'membership.deactivated',
  'membership.reactivated',
  'certificate.uploaded',
  'embed.session_created',
  'api_key.created',
  'api_key.revoked',
  'webhook.set',
  'webhook.secret_rotated',
  'contingency.started',
  'contingency.ended',
  'contingency.regularized',
  'partner.organization_created',
  'partner.organization_deleted',
  'partner.organization_updated',
  'partner.link_requested',
  'partner.link_canceled',
  'partner.organization_linked',
  'partner.organization_unlinked',
  'provider.linked',
  'provider.request_rejected',
  'provider.unlinked',
  'organization.signed_up',
  'organization.moved_to_production',
  'subscription.changed',
  'subscription.trial_ended',
  'subscription.cancellation_requested',
  'subscription.custom_plan_requested',
  'subscription.transfer_chosen',
  'subscription.transfer_reported',
  'collection.card_requested',
  'collection.card_canceled',
  'collection.auto_charge_stopped',
  'collection.subscription_canceled',
  'collection.subscription_resumed',
  'collection.pack_requested',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * What a user of an Organization did to its settings, users and roles (implementation plan 8.2;
 * BILLINGSOFT_ARCHITECTURE.md §5.3). Append-only: written by `recordAudit`, never updated or
 * deleted. Signing is audited apart (SigningEvent), platform actions too (PlatformAuditEvent).
 */
const auditEventSchema = new Schema(
  {
    /** Who acted: `user:<id>`, `apiClient:<id>` or `system:<job>`. */
    actor: { type: String, required: true, maxlength: 100 },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    /** The user the action concerns, when it concerns one. */
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    /** What changed: `{ field: { from, to } }`, or the values given. */
    details: { type: Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditEventSchema.plugin(tenantScopedPlugin);
auditEventSchema.index({ organizationId: 1, createdAt: -1 });

export type AuditEventAttributes = InferSchemaType<typeof auditEventSchema> & TenantOwned;

export const AuditEvent = model<AuditEventAttributes>('AuditEvent', auditEventSchema);
