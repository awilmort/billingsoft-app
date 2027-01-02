import { DELIVERY_STATUSES_WEBHOOK, OWN_WEBHOOK_EVENTS, WEBHOOK_EVENTS } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * The Organization's webhook (implementation plan 11.2; BILLINGSOFT_ARCHITECTURE.md §6.3): one URL
 * and the secret its deliveries are signed with, sealed at rest (it must be recoverable to sign).
 */
const endpointSchema = new Schema(
  {
    url: { type: String, required: true, maxlength: 500 },
    /** `SecretBox`-sealed. */
    secret: { type: String, required: true },
  },
  { timestamps: true },
);
endpointSchema.plugin(tenantScopedPlugin);
// One webhook per Organization.
endpointSchema.index({ organizationId: 1 }, { name: 'one_webhook', unique: true });

export type WebhookEndpointAttributes = InferSchemaType<typeof endpointSchema> & TenantOwned;
export const WebhookEndpoint = model<WebhookEndpointAttributes>('WebhookEndpoint', endpointSchema);

/**
 * One event on its way to the webhook: kept after delivery, and when it ran out of retries (as
 * `failed`), so nothing is dropped silently.
 */
const deliverySchema = new Schema(
  {
    /** The event's id: the same on every retry, for the consumer to deduplicate on. */
    eventId: { type: String, required: true },
    type: { type: String, enum: [...WEBHOOK_EVENTS, ...OWN_WEBHOOK_EVENTS], required: true },
    /** The JSON body, exactly as sent every time (the signature covers it). */
    body: { type: String, required: true },
    url: { type: String, required: true },
    status: { type: String, enum: DELIVERY_STATUSES_WEBHOOK, required: true, default: 'pending' },
    attempts: { type: Number, required: true, default: 0 },
    nextAttemptAt: { type: Date },
    lastStatus: { type: Number },
    lastError: { type: String, maxlength: 300 },
  },
  { timestamps: true },
);
deliverySchema.plugin(tenantScopedPlugin);
deliverySchema.index({ organizationId: 1, createdAt: -1 });
deliverySchema.index({ status: 1, nextAttemptAt: 1 });

export type WebhookDeliveryAttributes = InferSchemaType<typeof deliverySchema> & TenantOwned;
export const WebhookDeliveryRecord = model<WebhookDeliveryAttributes>(
  'WebhookDelivery',
  deliverySchema,
);
