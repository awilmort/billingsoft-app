import { model, Schema, type InferSchemaType } from 'mongoose';

export const PLATFORM_AUDIT_ACTIONS = [
  'platform.bootstrap',
  'platform.login',
  'platform.totp_enabled',
  'platform.totp_disabled',
  'organization.create',
  'organization.update',
  // Billing (§4.6): what an operator changed in the price list and the settings, and what they did
  // to a charge or a payment.
  'billing.plan_price_changed',
  'billing.settings_updated',
  'billing.charge_generated',
  'billing.charge_voided',
  'billing.payment_recorded',
  'billing.payment_reversed',
  'billing.pay_link_sent',
  'billing.price_change_scheduled',
  'billing.term_granted',
  'billing.collection_event_reviewed',
  'billing.price_change_canceled',
  'billing.account_locked',
  'billing.account_unlocked',
  'billing.transfer_approved',
  'billing.transfer_rejected',
] as const;

export type PlatformAuditAction = (typeof PLATFORM_AUDIT_ACTIONS)[number];

/**
 * What a BillingSoft operator did, and to which Organization (BILLINGSOFT_ARCHITECTURE.md §5.4).
 * Append-only: written by `recordPlatformAudit`, never updated or deleted. Global: platform actions
 * act across Organizations, and some (a login) concern none.
 */
const platformAuditEventSchema = new Schema(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'PlatformUser', required: true, index: true },
    action: { type: String, enum: PLATFORM_AUDIT_ACTIONS, required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', index: true },
    /** What changed: the created values, or `{ field: { from, to } }` for an update. */
    details: { type: Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export type PlatformAuditEventAttributes = InferSchemaType<typeof platformAuditEventSchema>;

export const PlatformAuditEvent = model('PlatformAuditEvent', platformAuditEventSchema);
