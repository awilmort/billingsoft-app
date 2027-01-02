import { PAYMENT_METHODS, PAYMENT_SOURCES, PAYMENT_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

const ecfRefSchema = new Schema(
  {
    /** The e-CF, a document of BillingSoft's own Organization. */
    documentId: { type: Schema.Types.ObjectId, required: true },
    encf: { type: String, required: true },
  },
  { _id: false },
);

/** The processor's reference to a payment: what makes a delivery of it twice a no-op. */
const providerRefSchema = new Schema(
  {
    name: { type: String, required: true, enum: ['handypay'] },
    /** The payment (or, failing that, the invoice or session) at the processor. */
    paymentRef: { type: String, required: true },
    invoiceRef: { type: String },
  },
  { _id: false },
);

/**
 * Money BillingSoft received from an Organization against a `BillingCharge` (§4.6). Recording one
 * is what issues the e-CF, an E31 to the Organization for the amount received, so each payment
 * links to it. Never lost: when the e-CF cannot be issued the payment stays, with the reason, and
 * the e-CF is issued again.
 *
 * `source` is how it reached BillingSoft: `manual`, a person recorded it in the console; HandyPay's
 * card collections are recorded the same way, through the same service, with `handypay` and the
 * processor's reference (`provider`), which is unique: one payment is never recorded twice. Global.
 */
const billingPaymentSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    chargeId: { type: Schema.Types.ObjectId, ref: 'BillingCharge', required: true },
    /** Pesos received, ITBIS included, and the card fee with it when it was paid by card. */
    amount: { type: Number, required: true, min: 0.01 },
    /**
     * The processing fee a card payment carried, which the customer pays: a line of the e-CF of its
     * own (`net`, before ITBIS) and `gross` of what was received. It pays nothing of the charge:
     * what the payment applies to it is `amount − gross`.
     */
    cardFee: {
      type: new Schema(
        {
          net: { type: Number, required: true, min: 0.01 },
          gross: { type: Number, required: true, min: 0.01 },
        },
        { _id: false },
      ),
    },
    paidAt: { type: Date, required: true },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    reference: { type: String, trim: true, maxlength: 100 },
    notes: { type: String, trim: true, maxlength: 500 },
    source: { type: String, enum: PAYMENT_SOURCES, required: true, default: 'manual' },
    provider: { type: providerRefSchema },
    /** The operator's email, or the integration that recorded it. */
    recordedBy: { type: String, trim: true },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: 'recorded' },
    ecf: { type: ecfRefSchema },
    /** The key of the attempt at issuing the e-CF: a rejected one is issued again under a new one. */
    ecfAttempt: { type: Number, required: true, default: 1, min: 1 },
    ecfError: { type: String, trim: true, maxlength: 1000 },
    /** Held while an e-CF is being issued for it, so two requests never issue two. */
    ecfLeaseUntil: { type: Date },
    emailedAt: { type: Date },
    /** When the operators were told DGII rejected its e-CF. */
    ecfAlertedAt: { type: Date },
    reversal: {
      type: new Schema(
        {
          at: { type: Date, required: true },
          reason: { type: String, required: true, trim: true, maxlength: 500 },
          by: { type: String, trim: true },
          /** The credit note (E34) that cancelled the e-CF. */
          creditNote: { type: ecfRefSchema },
        },
        { _id: false },
      ),
    },
  },
  { timestamps: true },
);

billingPaymentSchema.index({ chargeId: 1, createdAt: 1 });
billingPaymentSchema.index({ organizationId: 1, paidAt: -1 });
billingPaymentSchema.index({ paidAt: -1 });
billingPaymentSchema.index({ updatedAt: 1 });
billingPaymentSchema.index(
  { 'provider.paymentRef': 1 },
  { unique: true, partialFilterExpression: { 'provider.paymentRef': { $type: 'string' } } },
);

export type BillingPaymentAttributes = InferSchemaType<typeof billingPaymentSchema>;

export const BillingPayment = model('BillingPayment', billingPaymentSchema);
