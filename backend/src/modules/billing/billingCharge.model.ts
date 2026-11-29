import {
  CHARGE_KINDS,
  CHARGE_LINE_KINDS,
  CHARGE_STATUSES,
  LINE_TAXES,
  BILLING_INTERVALS,
  PLAN_IDS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

const lineSchema = new Schema(
  {
    kind: { type: String, enum: CHARGE_LINE_KINDS, required: true },
    description: { type: String, required: true, trim: true, maxlength: 250 },
    /** How many the line is of: a partner's charge has one line per plan, with its customers. */
    quantity: { type: Number, required: true, default: 1, min: 1 },
    /** Net, before ITBIS, after any discount: for all `quantity` of it. */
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
  },
  { _id: false },
);

/**
 * What an Organization owes BillingSoft for one cycle of a plan (BILLINGSOFT_ARCHITECTURE.md §4.6):
 * the plan, charged in advance on the day the cycle starts, and the extra transactions of the
 * calendar month before. A partner is charged for its customers' plans too. An amount to collect, not a fiscal
 * document: the e-CF is issued when a payment is recorded (`BillingPayment`).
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
     * `monthly`: a cycle of a plan charged in advance to the Organization's account, to be paid by
     * transfer; `proration`: a partner's new customer for the rest of the partner's cycle, made when
     * it is added; `subscription`: a term paid in advance by card; `pack`: transactions bought by card.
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
    /** `YYYY-MM` the cycle it charges starts in, in Dominican time. */
    period: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    /**
     * On a `monthly` charge, what cycle it is: the Organization whose plan it charges (`subjectId`:
     * itself, or a partner's customer, whose partner pays), the contract that cycle belongs to
     * (`anchorAt`, the day it started, which every cycle starts on a month later) and its number from
     * 0. One current charge exists for each; `cycleStart` (`YYYY-MM-DD`) says the day.
     */
    subjectId: { type: Schema.Types.ObjectId, ref: 'Organization' },
    anchorAt: { type: Date },
    cycleIndex: { type: Number, min: 0 },
    cycleStart: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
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
    /** False once voided: only a current charge is the one for its cycle. */
    isCurrent: { type: Boolean, required: true, default: true },
    notifiedAt: { type: Date },
    voidedAt: { type: Date },
    voidReason: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: String, required: true },
  },
  { timestamps: true },
);

// A cycle is charged once. A voided charge is replaced by a new one for the same cycle; MongoDB's
// partial indexes cannot say `status != void`, hence the flag. Card charges are made when they are
// paid, as many as are paid, so they are outside this.
billingChargeSchema.index(
  { subjectId: 1, anchorAt: 1, cycleIndex: 1 },
  {
    unique: true,
    name: 'cycle_subjectId_1_anchorAt_1_cycleIndex_1',
    partialFilterExpression: { isCurrent: true, kind: 'monthly', subjectId: { $exists: true } },
  },
);
billingChargeSchema.index(
  { externalKey: 1 },
  { unique: true, partialFilterExpression: { externalKey: { $exists: true } } },
);
billingChargeSchema.index({ status: 1, dueDate: 1 });
billingChargeSchema.index({ period: 1 });

export type BillingChargeAttributes = InferSchemaType<typeof billingChargeSchema>;

export const BillingCharge = model('BillingCharge', billingChargeSchema);
