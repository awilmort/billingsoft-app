import {
  BILLING_INTERVALS,
  DGII_ENVIRONMENTS,
  DISCOUNT_KINDS,
  LINE_TAXES,
  ONBOARDING_STATUSES,
  PLAN_IDS,
} from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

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
    /** Subscription plan (shared `PLAN_TERMS`): what sets its users and monthly transactions. */
    plan: { type: String, enum: PLAN_IDS, required: true },
    /** How it pays for the plan: monthly, or a year at a time with the annual discount. */
    billingInterval: { type: String, enum: BILLING_INTERVALS, required: true, default: 'monthly' },
    /**
     * A discount an operator granted on the plan's price, until an operator removes it. Never on a
     * custom plan or a partner's customer: neither is charged a published price by BillingSoft.
     */
    discount: { type: discountSchema },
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
     * Whether it provisions Organizations for its own customers and acts for them through the API
     * (BILLINGSOFT_ARCHITECTURE.md §6.4). A partner is otherwise an Organization like any other.
     * Set by platform operators only.
     */
    isPartner: { type: Boolean, required: true, default: false },
    /** The partner that provisioned this Organization, if one did. Immutable. */
    partnerId: { type: Schema.Types.ObjectId, ref: 'Organization', immutable: true },
    /** The partner's own identifier for it (Pilloto's tenant id), unique within the partner. */
    externalRef: { type: String, trim: true, maxlength: 100, immutable: true },
  },
  { timestamps: true },
);

organizationSchema.index(
  { partnerId: 1, externalRef: 1 },
  { unique: true, partialFilterExpression: { partnerId: { $exists: true } } },
);

export type OrganizationAttributes = InferSchemaType<typeof organizationSchema>;

export const Organization = model('Organization', organizationSchema);
