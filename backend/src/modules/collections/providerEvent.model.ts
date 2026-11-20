import { PROVIDER_EVENT_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * The inbox of HandyPay's webhooks: every verified delivery is stored under its event id before
 * anything is done with it, so a duplicate delivery is a no-op, a failed one is applied again, and
 * what could not be applied is kept for an operator (docs/HANDYPAY_INTEGRATION_PLAN.md §3).
 *
 * - `received`: not applied yet (or waiting for something it depends on, such as the charge of the
 *   month); the job tries again at `nextAttemptAt`;
 * - `processed` / `ignored`: done (`foreign`: it belongs to another product on the same account);
 * - `unmatched`: it could not be placed (no such charge, more than the balance…): an operator acts;
 * - `failed`: applying it raised; retried with a growing pause, then left for an operator.
 *
 * The payload is kept as received, since reapplying it needs it; it holds no card data, and logs
 * never print it. Global.
 */
const providerEventSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    status: { type: String, enum: PROVIDER_EVENT_STATUSES, required: true, default: 'received' },
    payload: { type: Schema.Types.Mixed, required: true },
    problem: { type: String, trim: true, maxlength: 500 },
    /** Another product's event on the shared HandyPay account, set aside: not a problem, not ours. */
    foreign: { type: Boolean },
    attempts: { type: Number, required: true, default: 0, min: 0 },
    nextAttemptAt: { type: Date },
    /** When the operators were told it needs them. */
    alertedAt: { type: Date },
    receivedAt: { type: Date, required: true, default: Date.now },
    processedAt: { type: Date },
  },
  { timestamps: false },
);

providerEventSchema.index({ status: 1, nextAttemptAt: 1 });

export type ProviderEventAttributes = InferSchemaType<typeof providerEventSchema>;

export const ProviderEventModel = model('ProviderEvent', providerEventSchema);
