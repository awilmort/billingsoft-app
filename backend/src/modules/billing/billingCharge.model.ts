import { CHARGE_LINE_KINDS, CHARGE_STATUSES, LINE_TAXES } from '@billingsoft/shared';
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

// An Organization is charged once a month. A voided charge is replaced by a new one for the same
// month; MongoDB's partial indexes cannot say `status != void`, hence the flag.
billingChargeSchema.index(
  { organizationId: 1, period: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true } },
);
billingChargeSchema.index({ status: 1, dueDate: 1 });
billingChargeSchema.index({ period: 1 });

export type BillingChargeAttributes = InferSchemaType<typeof billingChargeSchema>;

export const BillingCharge = model('BillingCharge', billingChargeSchema);
