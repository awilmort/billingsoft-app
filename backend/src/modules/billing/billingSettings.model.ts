import { LINE_TAXES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/** The one row of the platform's billing settings (§4.6). Global. */
export const BILLING_SETTINGS_KEY = 'platform';

const billingSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: BILLING_SETTINGS_KEY },
    tax: { type: String, enum: LINE_TAXES, default: 'exempt' },
    dueDays: { type: Number, default: 10, min: 0, max: 90 },
    notifyEmail: { type: String, trim: true, lowercase: true, default: '' },
    paymentInstructions: { type: String, trim: true, maxlength: 2000, default: '' },
    receiptPhone: { type: String, trim: true, maxlength: 30, default: '' },
    cardFeePercent: { type: Number, default: 4.9, min: 0, max: 20 },
    cardFeeFixed: { type: Number, default: 24, min: 0, max: 1000 },
  },
  { timestamps: true },
);

export type BillingSettingsAttributes = InferSchemaType<typeof billingSettingsSchema>;

export const BillingSettingsModel = model('BillingSettings', billingSettingsSchema);
