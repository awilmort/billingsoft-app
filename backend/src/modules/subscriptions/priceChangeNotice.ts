import type { BillingTax, MonthlyPrices, PriceChangeNotice } from '@billingsoft/shared';
import { currentPrices } from '../billing/planPrices';
import { scheduledPriceChange } from '../billing/priceChange.model';
import { getBillingSettings } from '../billing/settings';
import { planCheckout } from '../collections/checkoutPlan';
import { CollectionMandate } from '../collections/collectionMandate.model';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';

/** What the card fee and tax settings are, in the shape pricing wants. */
export async function pricingSettings(): Promise<{
  tax: BillingTax;
  cardFee: { percent: number; fixed: number };
}> {
  const { tax, cardFeePercent, cardFeeFixed } = await getBillingSettings();
  return { tax, cardFee: { percent: cardFeePercent, fixed: cardFeeFixed } };
}

/**
 * The price change a subscribed Organization has to deal with, if one is scheduled: what each of
 * its charges costs now and what each will cost, and whether it already confirmed the new price. An
 * Organization that has not paid yet has nothing to confirm: it subscribes at the new price.
 */
export async function priceChangeNoticeOf(
  organization: OrganizationDocument,
  now: Date,
): Promise<PriceChangeNotice | null> {
  if (!organization.term) return null;
  const change = await scheduledPriceChange();
  if (!change) return null;

  const [settings, listPrices, live] = await Promise.all([
    pricingSettings(),
    currentPrices(),
    CollectionMandate.find({
      organizationId: organization._id,
      status: { $in: ['active', 'past_due'] },
    }),
  ]);
  const prices: MonthlyPrices = {
    essential: change.prices.essential,
    pro: change.prices.pro,
    max: change.prices.max,
    partner: change.prices.partner,
  };
  const next = planCheckout(
    organization,
    { priceChange: { id: String(change._id), prices } },
    settings,
    listPrices,
    now,
  );
  if (!next) return null;
  const authorized = live.some(
    (mandate) => String(mandate.snapshot.priceChangeId) === String(change._id),
  );
  const old = live.find((mandate) => String(mandate.snapshot.priceChangeId) !== String(change._id));
  const current =
    old?.amount ??
    planCheckout(organization, {}, settings, listPrices, now)?.quote.total ??
    next.quote.total;
  return {
    id: String(change._id),
    effectiveOn: change.effectiveOn,
    currentTotal: current,
    newTotal: next.quote.total,
    authorized,
  };
}
