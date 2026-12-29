import { pricedPlanOf, type PlanId } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { addDays, dominicanDate } from '../../lib/dominicanTime';
import { isPrepaid } from '../subscriptions/entitlement';

/**
 * A contract that ended, kept until its extra transactions are charged (BILLINGSOFT_ARCHITECTURE.md
 * §4.6): what an Organization on the transfer track issued beyond its plan is charged on the next
 * charge after each month, so when the plan ends or is replaced, which means there is no next
 * charge for it, what is not charged yet is settled in a charge of its own. This is what that needs
 * to know of the contract. No I/O, so the rule is tested directly.
 */
export interface ClosedContract {
  plan: PlanId;
  monthlyPrice: number;
  /** A custom contract's transactions. */
  transactions?: number | null;
  /** The day it started: the first day its transactions were counted from. */
  startedAt: Date;
  /** The instant it ended. */
  endedAt: Date;
  /** The first day that is no longer its: `YYYY-MM-DD`, exclusive. */
  endsOn: string;
  /** Who owes its extras. Absent on those kept before it was recorded. */
  payerId?: Types.ObjectId | null;
}

/** What closing needs of an Organization as it was stored, and as it is about to be. */
export interface ContractState {
  _id: Types.ObjectId;
  plan: PlanId;
  partnerId?: Types.ObjectId | null;
  isActive: boolean;
  trialEndsAt?: Date | null;
  billing?: { manual?: boolean | null } | null;
  contract?: { monthlyPrice: number; transactions?: number | null; startedAt: Date } | null;
}

/**
 * The contract `before` had, if saving it as `after` ends it and it had transactions to charge:
 * it is deactivated (what it issued today is still its own), it is replaced by another (a new plan,
 * interval or contract starts new cycles: from that day, the new plan counts), or it stops being
 * charged by transfer (it chose to pay by card, which has no extras to charge). Not when it was a
 * trial or one that BillingSoft charges by card, whose transactions beyond the plan's were bought
 * in packs; not when it was already ended.
 */
export function closedContractOf(
  before: ContractState,
  after: ContractState,
  at: Date,
): ClosedContract | null {
  const contract = before.contract;
  if (!before.isActive || before.trialEndsAt || !contract) return null;
  if (isPrepaid(before)) return null;
  if (!pricedPlanOf(before.plan) && !contract.transactions) return null;

  const deactivated = !after.isActive;
  const replaced = after.contract?.startedAt.getTime() !== contract.startedAt.getTime();
  const leftTransfers = isPrepaid(after);
  if (!deactivated && !replaced && !leftTransfers) return null;

  const today = dominicanDate(at);
  return {
    plan: before.plan,
    monthlyPrice: contract.monthlyPrice,
    ...(contract.transactions && { transactions: contract.transactions }),
    startedAt: contract.startedAt,
    endedAt: at,
    endsOn: deactivated ? addDays(today, 1) : today,
    payerId: before.partnerId ?? before._id,
  };
}
