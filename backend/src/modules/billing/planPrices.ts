import {
  DEFAULT_MONTHLY_PRICES,
  PLAN_TERMS,
  PRICED_PLAN_IDS,
  type BillingPlan,
  type MonthlyPrices,
  type PricedPlanId,
} from '@billingsoft/shared';
import { PlanPrice } from './planPrice.model';

/**
 * The price list: what each plan costs now. A plan nobody has repriced costs what `PLAN_TERMS`
 * says. Editing a price changes what new subscriptions contract; an Organization keeps the price it
 * contracted (`Organization.contract`) until it changes plan.
 */
export async function currentPrices(): Promise<MonthlyPrices> {
  const rows = await PlanPrice.find().lean();
  const prices: Record<PricedPlanId, number> = { ...DEFAULT_MONTHLY_PRICES };
  for (const row of rows) prices[row.plan] = row.monthlyPrice;
  return prices;
}

/** The price list inside `prices` (a price change's, say), without anything else it carries. */
export const pricesOf = (prices: MonthlyPrices): MonthlyPrices =>
  Object.fromEntries(PRICED_PLAN_IDS.map((plan) => [plan, prices[plan]])) as Record<
    PricedPlanId,
    number
  >;

export async function currentPrice(plan: PricedPlanId): Promise<number> {
  return (await PlanPrice.findOne({ plan }).lean())?.monthlyPrice ?? DEFAULT_MONTHLY_PRICES[plan];
}

/** Every plan with its price and the history of it, in the order they are offered. */
export async function listPlans(): Promise<BillingPlan[]> {
  const rows = new Map((await PlanPrice.find().lean()).map((row) => [row.plan, row]));
  return PRICED_PLAN_IDS.map((plan) => {
    const row = rows.get(plan);
    return {
      plan,
      monthlyPrice: row?.monthlyPrice ?? DEFAULT_MONTHLY_PRICES[plan],
      users: PLAN_TERMS[plan].users,
      transactions: PLAN_TERMS[plan].transactions,
      history: (row?.history ?? []).map((change) => ({
        previous: change.previous ?? null,
        price: change.price,
        changedAt: change.changedAt.toISOString(),
        changedBy: change.changedBy,
      })),
    };
  });
}

/**
 * Sets a plan's price and records who did, from what. Answers whether it changed anything: setting
 * the price a plan already has records nothing. The first change also records the price the plan
 * started from, so its history is whole.
 */
export async function setPlanPrice(
  plan: PricedPlanId,
  monthlyPrice: number,
  changedBy: string,
  now: Date,
): Promise<{ changed: boolean; previous: number }> {
  const previous = await currentPrice(plan);
  if (previous === monthlyPrice) return { changed: false, previous };
  const existing = await PlanPrice.exists({ plan });
  await PlanPrice.updateOne(
    { plan },
    {
      $set: { monthlyPrice },
      $push: {
        history: {
          $each: [
            ...(existing
              ? []
              : [{ previous: null, price: previous, changedAt: now, changedBy: 'system' }]),
            { previous, price: monthlyPrice, changedAt: now, changedBy },
          ],
        },
      },
    },
    { upsert: true },
  );
  return { changed: true, previous };
}
