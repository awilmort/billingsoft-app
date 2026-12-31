import { BILLING_INTERVALS, LINE_TAXES, MANDATE_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * The card an Organization keeps on file with HandyPay for its subscription: the checkout it was
 * sent to, the HandyPay customer and subscription that came of it, and where it stands
 * (docs/HANDYPAY_INTEGRATION_PLAN.md §3). The card itself is HandyPay's; BillingSoft never sees it.
 *
 * `snapshot` is what the HandyPay subscription's amount was worked out from. A subscription's
 * amount is fixed, so when the plan, the interval or the tax no longer match it, the mandate is
 * `outdated` and the Organization confirms a new one. Global, with an explicit `organizationId`
 * like the rest of BillingSoft's own books.
 */
const collectionMandateSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    status: { type: String, enum: MANDATE_STATUSES, required: true, default: 'pending' },
    /** The checkout session the Organization was sent to (`cs_…`). */
    checkoutSessionId: { type: String, required: true },
    hpCustomerId: { type: String },
    hpSubscriptionId: { type: String },
    /** Pesos, ITBIS included: what each charge of the subscription is. */
    amount: { type: Number, required: true, min: 0.01 },
    billingInterval: { type: String, enum: BILLING_INTERVALS, required: true },
    /**
     * What each charge is made of, worked out when the Organization was sent to HandyPay: every
     * term it pays is a charge of these lines, whatever the price list says by then. A change of
     * plan, interval, price or tax is a new mandate, confirmed again.
     */
    snapshot: {
      type: new Schema(
        {
          plan: { type: String, required: true },
          billingInterval: { type: String, enum: BILLING_INTERVALS, required: true },
          monthlyPrice: { type: Number },
          tax: { type: String, enum: LINE_TAXES, required: true },
          lines: {
            type: [
              new Schema(
                {
                  kind: { type: String, enum: ['plan', 'fee'], required: true },
                  description: { type: String, required: true },
                  amount: { type: Number, required: true, min: 0 },
                },
                { _id: false },
              ),
            ],
            required: true,
          },
          subtotal: { type: Number, required: true },
          itbis: { type: Number, required: true },
          total: { type: Number, required: true },
          /** The price change it authorizes, if that is why it exists. */
          priceChangeId: { type: Schema.Types.ObjectId },
        },
        { _id: false },
      ),
      required: true,
    },
    /**
     * Its first payment continues the paid term the Organization already has (a price change
     * authorized in advance: HandyPay charges on the day that term ends) instead of starting one.
     */
    continuesTerm: { type: Boolean, required: true, default: false },
    /** Terms HandyPay has charged under it: 0 until its first payment. */
    paidPeriods: { type: Number, required: true, default: 0, min: 0 },
    /** When HandyPay charges it next, as it last said; absent until it is asked. */
    nextChargeAt: { type: Date },
    /** The invoice of the period it is in: what a refund at HandyPay names. */
    invoice: {
      type: new Schema(
        { ref: { type: String, required: true }, periodStart: { type: Date, required: true } },
        { _id: false },
      ),
    },
    /** The period whose charge could not be recorded and the operators were told of. */
    alertedPeriodStart: { type: Date },
    pastDueSince: { type: Date },
    /** Reminders sent for the card being past due: 1 when it failed, 2 after 3 days, 3 after 7. */
    dunningStage: { type: Number, required: true, default: 0, min: 0, max: 3 },
    canceledAt: { type: Date },
    createdBy: { type: String, required: true },
  },
  { timestamps: true },
);

// One card in force per Organization, and one waiting to be confirmed: a new one replaces the old
// only once HandyPay says it is active.
collectionMandateSchema.index(
  { organizationId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['active', 'past_due'] } },
    name: 'one_live_mandate',
  },
);
collectionMandateSchema.index(
  { organizationId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_mandate' },
);
collectionMandateSchema.index(
  { hpSubscriptionId: 1 },
  { unique: true, partialFilterExpression: { hpSubscriptionId: { $type: 'string' } } },
);
collectionMandateSchema.index({ checkoutSessionId: 1 }, { unique: true });
collectionMandateSchema.index({ status: 1, pastDueSince: 1 });
collectionMandateSchema.index({ status: 1, nextChargeAt: 1 });

export type CollectionMandateAttributes = InferSchemaType<typeof collectionMandateSchema>;

export const CollectionMandate = model('CollectionMandate', collectionMandateSchema);
