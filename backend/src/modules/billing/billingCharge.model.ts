import {
  CHARGE_KINDS,
  CHARGE_LINE_KINDS,
  CHARGE_STATUSES,
  LINE_TAXES,
  BILLING_INTERVALS,
  PLAN_IDS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

const customerSchema = new Schema(
  {
    id: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    razonSocial: { type: String, required: true },
    rnc: { type: String, required: true },
  },
  { _id: false },
);

const lineSchema = new Schema(
  {
    kind: { type: String, enum: CHARGE_LINE_KINDS, required: true },
    description: { type: String, required: true, trim: true, maxlength: 250 },
    /** Net, before ITBIS, after any discount. */
    amount: { type: Number, required: true, min: 0 },
    discount: {
      type: new Schema(
        {
          kind: { type: String, enum: ['percent', 'amount'], required: true },
          value: { type: Number, required: true },
          amount: { type: Number, required: true },
        },
        { _id: false },
      ),
    },
    proration: { type: Number, min: 0, max: 1 },
    customer: { type: customerSchema },
  },
  { _id: false },
);

/**
 * What one Organization owes BillingSoft for one month (BILLINGSOFT_ARCHITECTURE.md §4.6): its
 * plan, its extra transactions, and, for a partner, its customers' plans. An amount to collect, not
 * a fiscal document: the e-CF is issued when a payment is recorded (`BillingPayment`).
 *
 * Its figures never change once created; only what has been paid, and `status`, do. Global: the
 * platform's own books, naming the Organization it is for.
 */
const billingChargeSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    /** `COB-000001`. */
    number: { type: String, required: true, unique: true },
    /**
     * `monthly`: a month in arrears, charged to the Organization's account; `subscription`: a term
     * paid in advance by card; `pack`: transactions bought by card.
     */
    kind: { type: String, enum: CHARGE_KINDS, required: true, default: 'monthly' },
    /**
     * What paying it does, for a card charge: the plan and interval of the term it pays for, or
     * the transactions it buys. Set when it is created, never changed.
     */
    term: {
      type: new Schema(
        {
          plan: { type: String, enum: PLAN_IDS, required: true },
          billingInterval: { type: String, enum: BILLING_INTERVALS, required: true },
          monthlyPrice: { type: Number, min: 0 },
        },
        { _id: false },
      ),
    },
    pack: {
      type: new Schema({ transactions: { type: Number, required: true, min: 1 } }, { _id: false }),
    },
    /** Names the card payment it was created for, so one payment never creates two charges. */
    externalKey: { type: String },
    /** When what paying it grants (the term, the pack) was granted: only once. */
    fulfilledAt: { type: Date },
    /** When a refund took back what it granted: only once. */
    takenBackAt: { type: Date },
    /** `YYYY-MM` it is for, in Dominican time. */
    period: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    lines: { type: [lineSchema], validate: (lines: unknown[]) => lines.length > 0 },
    subtotal: { type: Number, required: true, min: 0 },
    tax: { type: String, enum: LINE_TAXES, required: true },
    itbis: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, required: true, min: 0, default: 0 },
    balance: { type: Number, required: true, min: 0 },
    status: { type: String, enum: CHARGE_STATUSES, required: true, default: 'open' },
    /** `YYYY-MM-DD`, Dominican time. */
    dueDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    /** False once voided: only a current charge is the Organization's charge for the month. */
    isCurrent: { type: Boolean, required: true, default: true },
    notifiedAt: { type: Date },
    voidedAt: { type: Date },
    voidReason: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: String, required: true },
  },
  { timestamps: true },
);

// An Organization is charged once a month, in arrears. A voided charge is replaced by a new one for
// the same month; MongoDB's partial indexes cannot say `status != void`, hence the flag. Card
// charges are made when they are paid, as many as are paid, so they are outside this.
billingChargeSchema.index(
  { organizationId: 1, period: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true, kind: 'monthly' } },
);
billingChargeSchema.index(
  { externalKey: 1 },
  { unique: true, partialFilterExpression: { externalKey: { $exists: true } } },
);
billingChargeSchema.index({ status: 1, dueDate: 1 });
billingChargeSchema.index({ period: 1 });

export type BillingChargeAttributes = InferSchemaType<typeof billingChargeSchema>;

export const BillingCharge = model('BillingCharge', billingChargeSchema);
