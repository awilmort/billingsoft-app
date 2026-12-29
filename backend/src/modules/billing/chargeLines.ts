import {
  overageAmountFor,
  planChargeFor,
  type BillingInterval,
  type ChargeLine,
  type MonthlyPrices,
  type PlanId,
} from '@billingsoft/shared';
import { addDays, daysBetween, dominicanDate, periodBounds } from '../../lib/dominicanTime';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { billingOf } from '../subscriptions/billing';
import { dayEs, fromCents, pesos, toCents } from './chargeMath';
import { cycleIndexAt, cycleStartDate, cycleWindow } from './cycles';
import type { UsageWindow } from './usageMonths';

/**
 * The lines of BillingSoft's charges, as pure functions of the Organizations and the prices (no
 * I/O, so each is tested directly): what an Organization's own plan comes to, and what a partner's
 * customers do, which is grouped so a partner with a hundred customers has a handful of lines, not
 * a hundred: one for each plan they use, with how many are on it, and one for the extra
 * transactions at each price.
 */

export const PLAN_NAME_ES: Record<PlanId, string> = {
  essential: 'Esencial',
  pro: 'Pro',
  max: 'Max',
  business: 'Business',
  scale: 'Scale',
  partner: 'Socio',
  custom: 'Personalizado',
};

/** What a line of a plan calls it: `Pro`, or `Personalizado de 30.000 transacciones`. */
const planNameOf = (plan: PlanId, transactions?: number | null): string =>
  PLAN_NAME_ES[plan] +
  (transactions ? ` de ${transactions.toLocaleString('es-DO')} transacciones` : '');

/** The cycle starting `start` and ending the day before `end`, as a line writes it. */
const cycleLabel = (start: Date, end: Date) =>
  `${dayEs(dominicanDate(start))} al ${dayEs(addDays(dominicanDate(end), -1))}`;

/** What a charge line says of a discount that took something off it. */
const discountText = (discount: { kind: 'percent' | 'amount'; value: number }) =>
  `descuento ${discount.kind === 'percent' ? `${discount.value}%` : pesos(discount.value)}`;

type Chargeable = Pick<
  OrganizationDocument,
  'plan' | 'discount' | 'partnerId' | 'contract' | 'billingInterval'
>;

/** What a partner's customer is billed as: monthly, always, whatever it was created with. */
const asCustomer = (customer: Chargeable): Chargeable => ({
  plan: customer.plan,
  discount: customer.discount,
  partnerId: customer.partnerId,
  contract: customer.contract,
  billingInterval: 'monthly',
});

/** What an Organization issued in a stretch of a month: where it was counted, and how many. */
export interface MonthUsage {
  window: UsageWindow;
  used: number;
}

/**
 * The line for the transactions beyond what a plan includes in `months`, which are over: each
 * month is measured against the plan's transactions on its own (what was not used in one is not
 * credited to another). `null` when there are none, or the plan includes none to go beyond.
 */
export function extrasLine(
  billing: Pick<ReturnType<typeof billingOf>, 'allowance' | 'overageUnitPrice'>,
  months: MonthUsage[],
  subject?: string,
): ChargeLine | null {
  const { allowance, overageUnitPrice } = billing;
  if (!allowance || !overageUnitPrice || months.length === 0) return null;
  const extra = months.reduce(
    (total, { used }) => total + Math.max(0, used - allowance.transactions),
    0,
  );
  if (extra === 0) return null;
  const first = months[0]!.window;
  const last = months[months.length - 1]!.window;
  return {
    kind: 'overage',
    description: `Transacciones adicionales${subject ? ` de ${subject}` : ''} × ${pesos(overageUnitPrice)} (${cycleLabel(first.start, last.end)})`,
    quantity: extra,
    amount: overageAmountFor(allowance, extra),
  };
}

export interface PlanLinesInput {
  organization: Chargeable;
  /** How it is charged: monthly, or a year at a time on the day of every twelfth cycle. */
  interval: BillingInterval;
  anchor: Date;
  /** The cycle charged, from 0. */
  index: number;
  /** The months, over by now, whose transactions beyond the plan's this charge carries. */
  months: MonthUsage[];
  prices: MonthlyPrices;
}

/**
 * The lines of one Organization's own plan in cycle `index` of `anchor`: the plan, charged in full
 * on the day the cycle starts (a year's price on the day of every twelfth, when it is charged by
 * the year), and the transactions of `months` beyond what the plan includes.
 */
export function planLines({
  organization,
  interval,
  anchor,
  index,
  months,
  prices,
}: PlanLinesInput): ChargeLine[] {
  const billing = billingOf(
    {
      plan: organization.plan,
      discount: organization.discount,
      partnerId: organization.partnerId,
      contract: organization.contract,
      billingInterval: interval,
    },
    0,
    prices,
  );
  const annual = interval === 'annual';
  const lines: ChargeLine[] = [];

  const plan = billing.charge;
  if (plan && plan.total > 0 && (!annual || index % 12 === 0)) {
    const window = cycleWindow(anchor, index);
    const discount = billing.discount && plan.discountAmount > 0 ? billing.discount : undefined;
    const product =
      organization.plan === 'partner'
        ? 'Tarifa de plataforma BillingSoft — '
        : 'Suscripción BillingSoft — ';
    lines.push({
      kind: 'plan',
      description:
        `${product}plan ${planNameOf(organization.plan, organization.contract?.transactions)}` +
        (annual
          ? `, pago anual (desde ${dayEs(cycleStartDate(anchor, index))})`
          : ` (${cycleLabel(window.start, window.end)})`) +
        (discount ? `, ${discountText(discount)}` : ''),
      quantity: 1,
      amount: plan.total,
      ...(discount && { discount: { ...discount, amount: plan.discountAmount } }),
    });
  }

  const extras = extrasLine(billing, months);
  if (extras) lines.push(extras);
  return lines;
}

/** A partner's customer and what it issued in the month whose extras a charge carries. */
export interface CustomerUsage {
  customer: Chargeable;
  /** Its transactions in that month (from the day its plan started, if that was in it). */
  used: number;
  /** Its plan is paid for already: only its extra transactions are charged. */
  planPaid?: boolean;
}

export interface CustomerLinesInput {
  customers: CustomerUsage[];
  anchor: Date;
  index: number;
  /** The month, over by now, whose extra transactions the charge carries; none on the first. */
  extrasPeriod: string | null;
  prices: MonthlyPrices;
}

/**
 * The lines of a partner's customers in cycle `index`: one for each plan they use, at the price
 * the partner pays for it, with the number of customers on it as its quantity; and one for the
 * extra transactions of the month before at each price, with how many as its quantity.
 */
export function customerLines({
  customers,
  anchor,
  index,
  extrasPeriod,
  prices,
}: CustomerLinesInput): ChargeLine[] {
  const window = cycleWindow(anchor, index);
  const plans = new Map<string, { line: ChargeLine; unit: number; discountUnit: number }>();
  const extras = new Map<number, number>();

  for (const { customer, used, planPaid } of customers) {
    const billing = billingOf(asCustomer(customer), 0, prices);
    const charge = billing.charge;
    if (!planPaid && charge && charge.total > 0) {
      const transactions = customer.contract?.transactions;
      const key = `${customer.plan}|${transactions ?? ''}|${charge.total}`;
      const found = plans.get(key);
      if (found) {
        found.line.quantity += 1;
      } else {
        const discount =
          billing.discount && charge.discountAmount > 0 ? billing.discount : undefined;
        plans.set(key, {
          unit: charge.total,
          discountUnit: charge.discountAmount,
          line: {
            kind: 'plan',
            description:
              `Clientes — plan ${planNameOf(customer.plan, transactions)} (${cycleLabel(window.start, window.end)})` +
              (discount ? `, ${discountText(discount)}` : ''),
            quantity: 1,
            amount: 0,
            ...(discount && { discount: { ...discount, amount: 0 } }),
          },
        });
      }
    }
    if (
      extrasPeriod &&
      billing.allowance &&
      billing.overageUnitPrice &&
      used > billing.allowance.transactions
    ) {
      const extra = used - billing.allowance.transactions;
      extras.set(billing.overageUnitPrice, (extras.get(billing.overageUnitPrice) ?? 0) + extra);
    }
  }

  const lines = [...plans.values()].map(({ line, unit, discountUnit }) => ({
    ...line,
    amount: fromCents(toCents(unit) * line.quantity),
    ...(line.discount && {
      discount: { ...line.discount, amount: fromCents(toCents(discountUnit) * line.quantity) },
    }),
  }));
  const month = extrasPeriod ? periodBounds(extrasPeriod) : null;
  for (const [unitPrice, extra] of extras) {
    lines.push({
      kind: 'overage',
      description: `Transacciones adicionales de clientes × ${pesos(unitPrice)} (${cycleLabel(month!.start, month!.end)})`,
      quantity: extra,
      amount: fromCents(toCents(unitPrice) * extra),
    });
  }
  return lines;
}

/** What a partner's customer owes for the days of the partner's cycle left when it was added (all of them, when added on the day it began). */
export interface Proration {
  plan: PlanId;
  transactions?: number | null;
  days: number;
  cycleDays: number;
  /** Pesos before ITBIS, after the partner's discount, for those days. */
  amount: number;
}

/**
 * What `customer` owes for the days left in the partner's cycle that `at` is in, prorated: the
 * partner's price for its plan, in the part of the cycle that remains (today included).
 */
export function prorationOf(
  customer: Chargeable,
  partnerAnchor: Date,
  at: Date,
  prices: MonthlyPrices,
): Proration | null {
  const billing = billingOf(asCustomer(customer), 0, prices);
  const allowance = billing.allowance;
  if (!allowance) return null;
  const window = cycleWindow(partnerAnchor, Math.max(0, cycleIndexAt(partnerAnchor, at)));
  const cycleDays = daysBetween(dominicanDate(window.start), dominicanDate(window.end));
  const days = Math.min(cycleDays, daysBetween(dominicanDate(at), dominicanDate(window.end)));
  const { total } = planChargeFor(
    allowance.monthlyPrice,
    'monthly',
    billing.discount,
    days / cycleDays,
  );
  if (total <= 0) return null;
  return {
    plan: customer.plan,
    ...(customer.contract?.transactions && { transactions: customer.contract.transactions }),
    days,
    cycleDays,
    amount: total,
  };
}

/**
 * The lines of the customers' prorated days, one for each plan and number of days they have, with
 * how many customers that is as its quantity.
 */
export function prorationLines(prorations: Proration[]): ChargeLine[] {
  const groups = new Map<string, { proration: Proration; quantity: number }>();
  for (const proration of prorations) {
    const key = `${proration.plan}|${proration.transactions ?? ''}|${proration.days}|${proration.amount}`;
    const found = groups.get(key);
    if (found) found.quantity += 1;
    else groups.set(key, { proration, quantity: 1 });
  }
  return [...groups.values()].map(({ proration, quantity }) => ({
    kind: 'plan' as const,
    description: `Clientes agregados — plan ${planNameOf(proration.plan, proration.transactions)}, ${
      proration.days === proration.cycleDays
        ? `ciclo completo de ${proration.cycleDays} días`
        : `prorrateo de ${proration.days} de ${proration.cycleDays} días`
    }`,
    quantity,
    amount: fromCents(toCents(proration.amount) * quantity),
  }));
}
