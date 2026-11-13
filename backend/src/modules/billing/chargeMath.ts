import type { BillingTax } from '@billingsoft/shared';
import {
  dominicanDate,
  dominicanPeriod,
  monthsBetween,
  periodBounds,
} from '../../lib/dominicanTime';

/**
 * Pure pieces of BillingSoft's own billing: the share of a month a plan is charged for, the
 * periods an annual plan is charged in, and the ITBIS of a charge. No I/O, so each is tested
 * directly. Money is handled in integer centavos so 0.1 + 0.2 never shows on a charge.
 */

export const toCents = (amount: number): number => Math.round((amount + Number.EPSILON) * 100);
export const fromCents = (cents: number): number => cents / 100;
export const round2 = (amount: number): number => fromCents(toCents(amount));

/** Round-half-up integer division, like an e-CF line's ITBIS is rounded. */
const divRound = (n: number, d: number) => Math.floor((n * 2 + d) / (d * 2));

/**
 * The days of `period` a term of a plan covers, in Dominican time: `from` and `to` are day numbers
 * (inclusive) out of the month's `of` days, and `count` how many of them. The day a term began is
 * its first day, and the day it ended (a plan change takes effect that day) is the first day of the
 * next one, so consecutive terms never share a day. A term that began after the period, or ended
 * before it, covers none.
 */
export function termDays(
  period: string,
  startedAt: Date,
  endedAt?: Date,
): { from: number; to: number; of: number; count: number } {
  const of = Number(dominicanDate(new Date(periodBounds(period).end.getTime() - 1)).slice(8));
  const dayIn = (instant: Date, before: number, after: number) => {
    const month = dominicanPeriod(instant);
    return month < period
      ? before
      : month > period
        ? after
        : Number(dominicanDate(instant).slice(8));
  };
  const from = dayIn(startedAt, 1, of + 1);
  const to = endedAt ? dayIn(endedAt, 1, of + 1) - 1 : of;
  return { from, to, of, count: Math.max(0, to - from + 1) };
}

/** The share of `period` a term covers (`termDays`), to four decimals. */
export function termShare(period: string, startedAt: Date, endedAt?: Date): number {
  const { count, of } = termDays(period, startedAt, endedAt);
  return Math.round((count / of) * 10_000) / 10_000;
}

/**
 * Whether an annual plan whose term began at `startedAt` is charged in `period`: the month the term
 * began, and every twelfth month after it. A month before it began is not.
 */
export function annualTermStartsIn(period: string, startedAt: Date): boolean {
  const months = monthsBetween(dominicanPeriod(startedAt), period);
  return months >= 0 && months % 12 === 0;
}

/** The percent ITBIS a line is charged at. */
export const taxRateOf = (tax: BillingTax): number =>
  tax === 'itbis18' ? 18 : tax === 'itbis16' ? 16 : 0;

export interface ChargeTotals {
  subtotal: number;
  itbis: number;
  total: number;
}

/**
 * The totals of a charge made of `lineAmounts` (net, before ITBIS). ITBIS is worked out on the sum
 * of the lines and rounded to the centavo, which is how the e-CF engine does it (`computeTotals`,
 * `TotalITBIS1 = MontoGravadoI1 × 18%`): a charge paid in one payment produces an e-CF with exactly
 * the same total.
 */
export function chargeTotals(lineAmounts: number[], tax: BillingTax): ChargeTotals {
  const net = lineAmounts.reduce((sum, amount) => sum + toCents(amount), 0);
  const itbis = divRound(net * taxRateOf(tax), 100);
  return { subtotal: fromCents(net), itbis: fromCents(itbis), total: fromCents(net + itbis) };
}

/**
 * The net amount (before ITBIS) of a single-line e-CF that comes closest to `gross`, the pesos
 * received, and the total that e-CF then has. ITBIS is rounded to the centavo, so about one gross
 * in six cannot be reached exactly by any net: then the nearest total is chosen, never more than a
 * centavo off, and the lower one when two are as near.
 */
export function netForGross(gross: number, tax: BillingTax): { net: number; total: number } {
  const rate = taxRateOf(tax);
  const target = toCents(gross);
  const totalOf = (net: number) => net + divRound(net * rate, 100);
  const estimate = Math.round((target * 100) / (100 + rate));
  let best = estimate;
  for (let net = estimate - 2; net <= estimate + 2; net++) {
    const nearer = Math.abs(totalOf(net) - target) - Math.abs(totalOf(best) - target);
    if (nearer < 0 || (nearer === 0 && totalOf(net) < totalOf(best))) best = net;
  }
  return { net: fromCents(best), total: fromCents(totalOf(best)) };
}

const MONTHS_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** `2026-11` → `noviembre 2026`, in the language of the documents BillingSoft sends. */
export function periodLabelEs(period: string): string {
  const [year, month] = period.split('-').map(Number) as [number, number];
  return `${MONTHS_ES[month - 1] ?? period} ${year}`;
}

/** Pesos as the documents BillingSoft sends write them. */
export const pesos = (amount: number): string =>
  new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' }).format(amount);
