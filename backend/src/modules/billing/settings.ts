import type { BillingSettings, UpdateBillingSettingsRequest } from '@billingsoft/shared';
import { BILLING_SETTINGS_KEY, BillingSettingsModel } from './billingSettings.model';

/** What billing settings are until an operator sets them. */
export const DEFAULT_BILLING_SETTINGS: BillingSettings = {
  // Software services in the Dominican Republic are exempt from ITBIS: an operator can change it.
  tax: 'exempt',
  dueDays: 10,
  notifyEmail: '',
  paymentInstructions: '',
  receiptPhone: '',
  // What HandyPay charges (4.9% + US$0.40, the latter at about RD$60 to the dollar): the customer's.
  cardFeePercent: 4.9,
  cardFeeFixed: 24,
};

export async function getBillingSettings(): Promise<BillingSettings> {
  const row = await BillingSettingsModel.findOne({ key: BILLING_SETTINGS_KEY }).lean();
  return {
    tax: row?.tax ?? DEFAULT_BILLING_SETTINGS.tax,
    dueDays: row?.dueDays ?? DEFAULT_BILLING_SETTINGS.dueDays,
    notifyEmail: row?.notifyEmail ?? DEFAULT_BILLING_SETTINGS.notifyEmail,
    paymentInstructions: row?.paymentInstructions ?? DEFAULT_BILLING_SETTINGS.paymentInstructions,
    receiptPhone: row?.receiptPhone ?? DEFAULT_BILLING_SETTINGS.receiptPhone,
    cardFeePercent: row?.cardFeePercent ?? DEFAULT_BILLING_SETTINGS.cardFeePercent,
    cardFeeFixed: row?.cardFeeFixed ?? DEFAULT_BILLING_SETTINGS.cardFeeFixed,
  };
}

/** Saves the settings and says what changed (`{ field: { from, to } }`), for the record of it. */
export async function saveBillingSettings(update: UpdateBillingSettingsRequest) {
  const before = await getBillingSettings();
  await BillingSettingsModel.updateOne(
    { key: BILLING_SETTINGS_KEY },
    { $set: update, $setOnInsert: { key: BILLING_SETTINGS_KEY } },
    { upsert: true },
  );
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of Object.keys(update) as (keyof BillingSettings)[]) {
    if (before[field] !== update[field])
      changes[field] = { from: before[field], to: update[field] };
  }
  return { settings: await getBillingSettings(), changes };
}
