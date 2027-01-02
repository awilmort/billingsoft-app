import type { PriceChangeNotice } from '@billingsoft/shared';
import { currentPrices, pricesOf } from '../billing/planPrices';
import { scheduledPriceChange } from '../billing/priceChange.model';
import { getBillingSettings } from '../billing/settings';
import { planCheckout } from '../collections/checkoutPlan';
import { CollectionMandate } from '../collections/collectionMandate.model';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';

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

  const [{ tax }, listPrices, live] = await Promise.all([
    getBillingSettings(),
    currentPrices(),
    CollectionMandate.find({
      organizationId: organization._id,
      status: { $in: ['active', 'past_due'] },
    }),
  ]);
  const prices = pricesOf(change.prices);
  const next = planCheckout(
    organization,
    { priceChange: { id: String(change._id), prices } },
    tax,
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
    planCheckout(organization, {}, tax, listPrices, now)?.quote.total ??
    next.quote.total;
  return {
    id: String(change._id),
    effectiveOn: change.effectiveOn,
    currentTotal: current,
    newTotal: next.quote.total,
    authorized,
  };
}
