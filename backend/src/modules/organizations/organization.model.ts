import {
  ACCOUNT_LOCK_REASONS,
  ADJUSTMENT_KINDS,
  ADJUSTMENT_MODES,
  BILLING_INTERVALS,
  DGII_ENVIRONMENTS,
  DISCOUNT_KINDS,
  LINE_TAXES,
  ONBOARDING_STATUSES,
  PLAN_IDS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { pricedPlanOf } from '@billingsoft/shared';
import { closedContractOf } from '../billing/contractClosing';
import { currentPrice } from '../billing/planPrices';

/** A discount on the plan's price (shared `planDiscountSchema`): a percentage or an amount in pesos. */
const discountSchema = new Schema(
  {
    kind: { type: String, enum: DISCOUNT_KINDS, required: true },
    value: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

/**
 * One BillingSoft customer: one Dominican taxpayer (BILLINGSOFT_ARCHITECTURE.md §4.3). Global, not
 * tenant-scoped — it is the tenant. Never hard-deleted (retention, §3.8): `isActive: false` instead.
 */
const organizationSchema = new Schema(
  {
    razonSocial: { type: String, required: true, trim: true },
    /**
     * 9 digits for a company RNC, 11 for a person's cédula. Unique: one Organization per taxpayer.
     * Immutable: a different taxpayer is a different Organization. The one exception is an operator
     * correcting an Organization that has never been in production (`rncChange.ts`).
     */
    rnc: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      match: /^(\d{9}|\d{11})$/,
    },
    /**
     * Subscription plan (shared `PLAN_TERMS`): what sets its users and monthly transactions. The
     * `partner` plan, which only an operator assigns, is what makes it a partner (§6.4): it may
     * provision Organizations for its own customers and act for them through the API.
     */
    plan: { type: String, enum: PLAN_IDS, required: true },
    /** How it pays for the plan: monthly, or a year at a time with the annual discount. */
    billingInterval: { type: String, enum: BILLING_INTERVALS, required: true, default: 'monthly' },
    /**
     * A discount an operator granted on the plan's price, until an operator removes it. Never on a
     * custom plan (no published price) or a partner's customer (the partner already gets its
     * customers' plans below retail).
     */
    discount: { type: discountSchema },
    /**
     * What it contracted: the plan's monthly price on the day it subscribed or last changed plan
     * (a later edit of the price list does not reach it), and when that plan, or its billing
     * interval, began: the day its cycles start, charged in full that day and again on the same day
     * of every month (a year's price on that day of every twelfth, for an annual plan). Kept by `save`
     * whenever the plan, the interval or the trial changes; absent on a custom plan with no
     * contract (quoted) and on Organizations that predate it, which are charged the list price. A
     * custom plan with a contract carries the transactions it was agreed for.
     */
    contract: {
      type: new Schema(
        {
          monthlyPrice: { type: Number, required: true, min: 0 },
          /**
           * The monthly transactions a custom plan was agreed for (shared `plans.ts`, "Custom
           * plans"); absent on a priced plan, whose transactions are the plan's.
           */
          transactions: { type: Number, min: 1 },
          startedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    /** How BillingSoft bills it (§4.6). */
    billing: {
      type: new Schema(
        {
          /** Where its charges and receipts go; empty: the Organization's own `email`. */
          email: { type: String, trim: true, lowercase: true, maxlength: 80 },
          /** An operator stopped charging it: the monthly run skips it. */
          paused: { type: Boolean },
          /**
           * An operator bills it by hand: monthly, in arrears, recording its payments (transfers,
           * deposits) itself. It pays no card subscription and is never locked for not paying one:
           * for the few customers that are not on card (shared `prepaid.ts`).
           */
          manual: { type: Boolean },
        },
        { _id: false },
      ),
    },
    /**
     * The term it has paid for, when BillingSoft charges it directly (shared `prepaid.ts`): paid in
     * advance, by card, from `anchorAt` (the day it first paid, the day of the month it renews on)
     * for `periods` terms of `periodMonths` months each, so it is paid through `paidThrough`. Set
     * by a payment, never by hand but an operator's grant. Absent until it first pays.
     */
    term: {
      type: new Schema(
        {
          anchorAt: { type: Date, required: true },
          periodMonths: { type: Number, required: true, min: 1 },
          periods: { type: Number, required: true, min: 1 },
          paidThrough: { type: Date, required: true },
          /** Set when the Organization cancels the renewal; cleared when it renews again. */
          canceledAt: { type: Date },
        },
        { _id: false },
      ),
    },
    /**
     * Until when it may keep issuing after its discount stopped covering the whole price of its plan
     * (`PAST_DUE_GRACE_DAYS` days to pay for it). Set by an operator's change, absent otherwise.
     */
    paymentGraceUntil: { type: Date },
    /**
     * The last renewal reminder it was sent for the term ending at `paidThrough`, when nothing
     * charges it by itself (no card on file): so each is sent once.
     */
    renewalNotice: {
      type: new Schema(
        { paidThrough: { type: Date, required: true }, stage: { type: Number, required: true } },
        { _id: false },
      ),
    },
    /**
     * It asked to cancel while BillingSoft bills it by hand (a quoted plan, a partner, one an
     * operator charges): there is no card to stop, so an operator ends its plan with it. Cleared
     * when it withdraws the request.
     */
    cancellationRequest: {
      type: new Schema(
        {
          requestedAt: { type: Date, required: true },
          requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        },
        { _id: false },
      ),
    },
    /**
     * It asked for a custom plan of `transactions` a month (shared `plans.ts`): an operator
     * reviews it, and answers by assigning the plan or declining. Cleared when it is answered.
     */
    customPlanRequest: {
      type: new Schema(
        {
          transactions: { type: Number, required: true, min: 1 },
          requestedAt: { type: Date, required: true },
          requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        },
        { _id: false },
      ),
    },
    /**
     * Why it cannot issue until someone says so, when it cannot: `overdue`, a charge to pay by
     * transfer went unpaid past its due date and the days of grace (set by the billing job, lifted
     * when the payment is confirmed), or `operator`, an operator locked it by hand (lifted only by
     * an operator). Its documents and its data stay available. A partner's customers are locked
     * with their partner.
     */
    lock: {
      type: new Schema(
        {
          reason: { type: String, enum: ACCOUNT_LOCK_REASONS, required: true },
          at: { type: Date, required: true },
          /** The operator who locked it; absent when the job did. */
          by: { type: String, trim: true },
          /** What the operator wrote: why, and what was agreed with the customer. */
          note: { type: String, trim: true, maxlength: 500 },
        },
        { _id: false },
      ),
    },
    /**
     * The contracts it had that ended, by a new plan, by being deactivated or by leaving the
     * transfers, whose extra transactions are not charged yet: the billing run settles each in a
     * charge of its own and removes it (`billing/contractClosing.ts`). Kept by the save that ends
     * them, whoever makes it.
     */
    closedContracts: {
      type: [
        new Schema(
          {
            plan: { type: String, enum: PLAN_IDS, required: true },
            monthlyPrice: { type: Number, required: true, min: 0 },
            transactions: { type: Number, min: 1 },
            startedAt: { type: Date, required: true },
            endedAt: { type: Date, required: true },
            /** Who owes its extras: the Organization itself, or the partner it was a customer of. */
            payerId: { type: Schema.Types.ObjectId, ref: 'Organization' },
            endsOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    /**
     * A partner's customer was added part-way through the partner's cycle and owes the days left in
     * it, to be put on the partner's next monthly charge: the plan it was added on, the days and
     * the amount (prorated, at the partner's price). It stays owed if the customer is deactivated
     * before. Cleared by the charge that carries it.
     */
    pendingProration: {
      type: new Schema(
        {
          plan: { type: String, enum: PLAN_IDS, required: true },
          /** The monthly transactions of a custom plan, which tell one custom plan from another. */
          transactions: { type: Number, min: 1 },
          days: { type: Number, required: true, min: 1 },
          cycleDays: { type: Number, required: true, min: 1 },
          /** Pesos before ITBIS, after the partner's discount. */
          amount: { type: Number, required: true, min: 0 },
          /** The day the partner pays for it from: no charge made before carries it. */
          since: { type: Date, required: true },
          /** The partner that owes it, once the Organization is no longer its customer. */
          payerId: { type: Schema.Types.ObjectId, ref: 'Organization' },
        },
        { _id: false },
      ),
    },
    /** Transactions it bought and has not used: they carry over, whatever the period. */
    packBalance: { type: Number, required: true, default: 0, min: 0 },
    /** The last warning of running out of transactions it was sent, so each is sent once a period. */
    quotaNotice: {
      type: new Schema(
        { windowStart: { type: Date, required: true }, level: { type: Number, required: true } },
        { _id: false },
      ),
    },
    /** The latest version of the terms and conditions it accepted, and by whom. */
    acceptedTerms: {
      type: new Schema(
        {
          version: { type: String, required: true },
          acceptedAt: { type: Date, required: true },
          acceptedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        },
        { _id: false },
      ),
    },
    /**
     * Set when it signed up for a free trial: the trial ends then. Absent once subscribed, and for
     * Organizations an operator or a partner provisioned.
     */
    trialEndsAt: { type: Date },
    /**
     * Where it is, as its e-CFs state it (`DireccionEmisor`, which DGII requires of every issuer).
     * Asked for at provisioning; Organizations provisioned before cannot issue until it is set.
     */
    address: { type: String, trim: true, maxlength: 100 },
    /** `NombreComercial`, as the Organization's e-CFs state it. */
    tradeName: { type: String, trim: true, maxlength: 150 },
    /** `CorreoEmisor`. */
    email: { type: String, trim: true, maxlength: 80 },
    /** The tax a new document line starts with, where its type admits it (Settings). */
    defaultTax: { type: String, enum: LINE_TAXES, required: true, default: 'itbis18' },
    /** What a new invoice of the dashboard starts with: prices that include ITBIS, the legal tip. */
    pricesIncludeTax: { type: Boolean, required: true, default: false },
    legalTip: { type: Boolean, required: true, default: false },
    /** Named discounts and surcharges to add to a document in one click (Settings). */
    fees: {
      type: [
        new Schema(
          {
            kind: { type: String, enum: ADJUSTMENT_KINDS, required: true },
            description: { type: String, required: true, trim: true, maxlength: 45 },
            tax: { type: String, enum: LINE_TAXES, required: true },
            mode: { type: String, enum: ADJUSTMENT_MODES, required: true },
            value: { type: String, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    /** The DGII environment this Organization is certified against (§3.5). */
    ambiente: { type: String, enum: DGII_ENVIRONMENTS, required: true, default: 'testecf' },
    /**
     * Onboarding (certificate uploaded, sequences authorized, first document accepted): `pending` from
     * provisioning until Phase 10 builds the checklist that completes it.
     */
    onboardingStatus: {
      type: String,
      enum: ONBOARDING_STATUSES,
      required: true,
      default: 'pending',
    },
    isActive: { type: Boolean, required: true, default: true },
    /**
     * The partner this Organization is a customer of: the one that provisioned it, or the one its
     * owner linked it to (`linkedAt`). Written there and by the link alone, so immutable to any other
     * update. Its plan is charged to the partner (BILLINGSOFT_ARCHITECTURE.md §6.4).
     */
    partnerId: { type: Schema.Types.ObjectId, ref: 'Organization', immutable: true },
    /**
     * When its owner linked it to `partnerId`, for an Organization that existed before
     * (`partners/linkRequests.service.ts`): it keeps its users, and either side can end the link.
     */
    linkedAt: { type: Date },
    /**
     * A partner's customer for testing the integration (shared `PARTNER_MAX_SANDBOXES`): free,
     * never leaves DGII's test environment, and its RNC is a placeholder BillingSoft chose, never
     * a real taxpayer's. The partner may delete it for good (`purgeSandbox`). Absent on a real one.
     */
    sandbox: { type: Boolean },
    /**
     * When it began to be billed to its partner, when that is not the day it was created: a customer
     * that was for testing and became a real one, or one that was linked (from the end of the term
     * it had already paid). Its partner's charges count it from the cycle after.
     */
    billableSince: { type: Date },
    /** The partner's own identifier for it (Pilloto's tenant id), unique within the partner. */
    externalRef: { type: String, trim: true, maxlength: 100, immutable: true },
  },
  { timestamps: true },
);

/**
 * Keeps `contract` (BILLINGSOFT_ARCHITECTURE.md §4.6): a plan chosen locks the list price of that
 * day, and a new plan or billing interval starts a new cycle, whoever changes it (the Organization,
 * its partner, an operator, a sign-up): there is no credit for what was paid, the plan is charged in
 * full from that day and its cycle begins then. A trial that ends begins the subscription that day,
 * at the price chosen when it signed up, and an Organization reactivated begins again at the same
 * price. Deactivating changes nothing: nothing is charged to an inactive Organization. Updates
 * that bypass `save` (tests) leave it as it is.
 */
organizationSchema.pre('save', async function () {
  // A contract set on purpose (an operator's or a customer's choice, dated by the caller) is kept.
  if (!this.isNew && this.isModified('contract')) return;
  const endsTrial = !this.isNew && this.isModified('trialEndsAt') && !this.trialEndsAt;
  const changesPlan = this.isModified('plan') || this.isModified('billingInterval');
  const reactivates = !this.isNew && this.isModified('isActive') && this.isActive;
  if (!this.isNew && !endsTrial && !changesPlan && !reactivates) return;

  const priced = pricedPlanOf(this.plan);
  // A custom plan keeps the contract it was given (with its transactions); with none it is quoted.
  const customTransactions = !priced ? this.contract?.transactions : undefined;
  if (!priced && !customTransactions) {
    this.contract = undefined;
    return;
  }
  const keepsPrice = !this.isNew && !this.isModified('plan') && this.contract;
  this.contract = {
    monthlyPrice: priced
      ? keepsPrice
        ? this.contract!.monthlyPrice
        : await currentPrice(priced)
      : this.contract!.monthlyPrice,
    ...(customTransactions && { transactions: customTransactions }),
    startedAt: new Date(),
  };
});

/**
 * Keeps the contract this save ends (`closedContractOf`), so that what it issued beyond its plan is
 * charged although no next charge will carry it. After the hook above, so `contract` is the one it
 * leaves with; the stored document is read for the one it had.
 */
organizationSchema.pre('save', async function () {
  if (
    this.isNew ||
    !['plan', 'billingInterval', 'contract', 'isActive', 'billing'].some((path) =>
      this.isModified(path),
    )
  ) {
    return;
  }
  const before = await (this.constructor as typeof Organization)
    .findById(this._id)
    .session(this.$session())
    .lean();
  const closed = before && closedContractOf(before, this, new Date());
  if (closed) {
    if (this.closedContracts) this.closedContracts.push(closed);
    else this.set('closedContracts', [closed]);
  }
});

organizationSchema.index(
  { partnerId: 1, externalRef: 1 },
  { unique: true, partialFilterExpression: { partnerId: { $exists: true } } },
);

export type OrganizationAttributes = InferSchemaType<typeof organizationSchema>;

export const Organization = model('Organization', organizationSchema);
