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
     * interval, began (the day its first month is prorated from, and the anniversary of an annual
     * plan). Kept by `save` whenever the plan or the interval changes; absent on a custom plan
     * (quoted) and on Organizations that predate it, which are charged the list price.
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
    /** How BillingSoft bills it (§4.6). */
    billing: {
      type: new Schema(
        {
          /** Where its charges and receipts go; empty: the Organization's own `email`. */
          email: { type: String, trim: true, lowercase: true, maxlength: 80 },
          /** An operator stopped charging it: the monthly run skips it. */
          paused: { type: Boolean },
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
     * Onboarding (certificate uploaded, sequences authorized, directory registered): `pending` from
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
 * Keeps `contract`: a plan chosen locks the list price of that day, and a new billing interval
 * restarts the term, whoever changes it (the Organization, its partner, an operator, a sign-up).
 * Updates that bypass `save` (tests) leave it as it is.
 */
organizationSchema.pre('save', async function () {
  if (!this.isNew && !this.isModified('plan') && !this.isModified('billingInterval')) return;
  const priced = pricedPlanOf(this.plan);
  if (!priced) {
    this.contract = undefined;
    return;
  }
  const keepsPrice = !this.isNew && !this.isModified('plan') && this.contract;
  this.contract = {
    monthlyPrice: keepsPrice ? this.contract!.monthlyPrice : await currentPrice(priced),
    startedAt: new Date(),
  };
});

organizationSchema.index(
  { partnerId: 1, externalRef: 1 },
  { unique: true, partialFilterExpression: { partnerId: { $exists: true } } },
);

export type OrganizationAttributes = InferSchemaType<typeof organizationSchema>;

export const Organization = model('Organization', organizationSchema);
