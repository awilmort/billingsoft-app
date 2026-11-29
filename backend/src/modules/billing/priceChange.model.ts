import { DEFAULT_MONTHLY_PRICES, type PricedPlanId } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

const priceOf = (plan: PricedPlanId) => ({
  type: Number,
  required: true,
  min: 0,
  default: DEFAULT_MONTHLY_PRICES[plan],
});

/**
 * A change of the price list that reaches Organizations already subscribed. A card subscription's
 * amount is fixed, so each Organization is told in advance (shared `PRICE_CHANGE_MIN_NOTICE_DAYS`)
 * and confirms the new price with a new subscription that begins when the term it paid for ends.
 * On `effectiveOn` the price list takes the new prices, and a subscription not confirmed by then
 * stops renewing: its Organization pays the new price to keep working. Global.
 */
const priceChangeSchema = new Schema(
  {
    /** `YYYY-MM-DD`, Dominican time. */
    effectiveOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    /**
     * Monthly price per plan, pesos before ITBIS. A change made before a plan existed has no price
     * for it, and reads as the plan's starting price.
     */
    prices: {
      type: new Schema(
        {
          essential: priceOf('essential'),
          pro: priceOf('pro'),
          max: priceOf('max'),
          business: priceOf('business'),
          scale: priceOf('scale'),
          partner: priceOf('partner'),
        },
        { _id: false },
      ),
      required: true,
    },
    status: {
      type: String,
      enum: ['scheduled', 'applied', 'canceled'],
      required: true,
      default: 'scheduled',
    },
    /** The Organizations told of it when it was announced, and later, a week before. */
    announcedAt: { type: Date },
    reminderSentAt: { type: Date },
    appliedAt: { type: Date },
    /** An operator's email. */
    createdBy: { type: String, required: true, trim: true },
  },
  { timestamps: true },
);

// One change is pending at a time.
priceChangeSchema.index(
  { status: 1 },
  { unique: true, partialFilterExpression: { status: 'scheduled' } },
);

export type PriceChangeAttributes = InferSchemaType<typeof priceChangeSchema>;
export const PriceChange = model('PriceChange', priceChangeSchema);

/** The price change waiting to take effect, if any. */
export const scheduledPriceChange = () => PriceChange.findOne({ status: 'scheduled' });
