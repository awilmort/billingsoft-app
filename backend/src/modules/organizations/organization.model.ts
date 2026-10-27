import { DGII_ENVIRONMENTS, LINE_TAXES, ONBOARDING_STATUSES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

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
    /** Subscription plan; the catalog of plans arrives with billing (Phase 6). */
    plan: { type: String, required: true, trim: true },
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
  },
  { timestamps: true },
);

export type OrganizationAttributes = InferSchemaType<typeof organizationSchema>;

export const Organization = model('Organization', organizationSchema);
