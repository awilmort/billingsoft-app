import {
  BILLING_INTERVALS,
  DGII_ENVIRONMENTS,
  DISCOUNT_KINDS,
  LINE_TAXES,
  ONBOARDING_STATUSES,
  PLAN_IDS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { pricedPlanOf } from '@billingsoft/shared';
import { nextDominicanMidnight } from '../../lib/dominicanTime';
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
     * Immutable: a different taxpayer is a different Organization.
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
     * interval, began (the day its first month is charged from, and the anniversary of an annual
     * plan). Kept by `save` whenever the plan, the interval or the trial changes; absent on a custom
     * plan (quoted) and on Organizations that predate it, which are charged the list price.
     */
    contract: {
      type: new Schema(
        {
          monthlyPrice: { type: Number, required: true, min: 0 },
          startedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    /**
     * The contracts it had before, from the oldest: what a plan or interval change leaves behind,
     * so the month it happened in is charged in parts, each at the plan it was on. Only contracts
     * that were being charged (not a trial's, not a custom plan's). Appended by `save`.
     */
    previousContracts: {
      type: [
        new Schema(
          {
            plan: { type: String, enum: PLAN_IDS, required: true },
            billingInterval: { type: String, enum: BILLING_INTERVALS, required: true },
            monthlyPrice: { type: Number, required: true, min: 0 },
            startedAt: { type: Date, required: true },
            endedAt: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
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
     * The partner that provisioned this Organization, if one did. Immutable. Such a customer signs
     * in to BillingSoft only to upload its certificate and complete its DGII certification, and its
     * plan is charged to the partner (BILLINGSOFT_ARCHITECTURE.md §6.4).
     */
    partnerId: { type: Schema.Types.ObjectId, ref: 'Organization', immutable: true },
    /** The partner's own identifier for it (Pilloto's tenant id), unique within the partner. */
    externalRef: { type: String, trim: true, maxlength: 100, immutable: true },
  },
  { timestamps: true },
);

/**
 * Keeps `contract` and `previousContracts` (BILLINGSOFT_ARCHITECTURE.md §4.6): a plan chosen locks
 * the list price of that day, and a new billing interval restarts the term, whoever changes it (the
 * Organization, its partner, an operator, a sign-up). The contract that was being charged is kept
 * in `previousContracts` when it ends, so the month is charged in parts, each at the plan it was on:
 * - a plan or interval change takes effect now, and the day of the change belongs to the new one;
 * - a deactivation ends it with the day, which is charged: what an Organization used that day is
 *   owed, so the term runs to the end of it;
 * - a reactivation begins a new one at the same price, from now, or from the next day if the
 *   Organization is reactivated on the day it was deactivated (a day is charged once).
 * A trial's contract is not kept, since nothing was charged; a trial that ends begins the
 * subscription that day, at the price chosen when it signed up. Updates that bypass `save` (tests)
 * leave it as it is.
 */
organizationSchema.pre('save', async function () {
  const endsTrial = !this.isNew && this.isModified('trialEndsAt') && !this.trialEndsAt;
  const changesPlan = this.isModified('plan') || this.isModified('billingInterval');
  const activation = !this.isNew && this.isModified('isActive');
  const deactivates = activation && !this.isActive;
  const reactivates = activation && this.isActive;
  if (!this.isNew && !endsTrial && !changesPlan && !deactivates && !reactivates) return;

  const now = new Date();
  if (!this.isNew && (changesPlan || deactivates)) {
    const before = await model('Organization')
      .findById(this._id)
      .session(this.$session())
      .select('plan billingInterval contract trialEndsAt isActive createdAt')
      .lean<
        Pick<
          OrganizationAttributes,
          'plan' | 'billingInterval' | 'contract' | 'trialEndsAt' | 'isActive' | 'createdAt'
        >
      >();
    const was = before && pricedPlanOf(before.plan);
    // An inactive Organization's term was ended when it was deactivated.
    if (before?.isActive && was && !before.trialEndsAt) {
      this.previousContracts.push({
        plan: before.plan,
        billingInterval: before.billingInterval,
        monthlyPrice: before.contract?.monthlyPrice ?? (await currentPrice(was)),
        startedAt: before.contract?.startedAt ?? before.createdAt,
        endedAt: deactivates ? nextDominicanMidnight(now) : now,
      });
    }
  }
  // Deactivating changes nothing of the contract it was on: it is no longer current, and
  // reactivating begins the next.
  if (deactivates && !changesPlan) return;

  const priced = pricedPlanOf(this.plan);
  if (!priced) {
    this.contract = undefined;
    return;
  }
  const keepsPrice = !this.isNew && !this.isModified('plan') && this.contract;
  const lastEnded = this.previousContracts.at(-1)?.endedAt;
  this.contract = {
    monthlyPrice: keepsPrice ? this.contract!.monthlyPrice : await currentPrice(priced),
    startedAt: reactivates && lastEnded && lastEnded > now ? lastEnded : now,
  };
});

organizationSchema.index(
  { partnerId: 1, externalRef: 1 },
  { unique: true, partialFilterExpression: { partnerId: { $exists: true } } },
);

export type OrganizationAttributes = InferSchemaType<typeof organizationSchema>;

export const Organization = model('Organization', organizationSchema);
