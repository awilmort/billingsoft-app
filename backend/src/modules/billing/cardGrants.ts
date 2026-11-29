import { TRANSFER_CHARGE_KINDS } from '@billingsoft/shared';
import { Organization } from '../organizations/organization.model';
import type { Types } from 'mongoose';
import { BillingCharge } from './billingCharge.model';

/**
 * What a card charge granted (a paid term, a pack of transactions) is taken back, and the charge
 * itself marked refunded, when its payment is reversed (a refund at HandyPay, or an operator reversing it).
 * A card charge exists only because it was paid: unpaid again it would be an invoice nobody owes.
 * Safe to run again: what was granted is taken back once, and a cancelled charge stays cancelled.
 */
export async function takeBackCardCharge(chargeId: Types.ObjectId, now: () => Date): Promise<void> {
  const charge = await BillingCharge.findOneAndUpdate(
    { _id: chargeId, fulfilledAt: { $exists: true }, takenBackAt: { $exists: false } },
    { $set: { takenBackAt: now() } },
  );
  if (charge?.kind === 'pack' && charge.pack) {
    const taken = charge.pack.transactions;
    await Organization.updateOne(
      { _id: charge.organizationId },
      [{ $set: { packBalance: { $max: [0, { $subtract: ['$packBalance', taken] }] } } }],
      { updatePipeline: true },
    );
  } else if (charge?.kind === 'subscription') {
    await Organization.updateOne(
      { _id: charge.organizationId, 'term.paidThrough': { $gt: now() } },
      { $set: { 'term.paidThrough': now() } },
    );
  }
  // It stays on record as refunded (the customer sees it was given back, not that it vanished).
  await BillingCharge.updateOne(
    {
      _id: chargeId,
      kind: { $nin: [...TRANSFER_CHARGE_KINDS] },
      status: { $nin: ['void', 'refunded'] },
    },
    { $set: { status: 'refunded', isCurrent: false, paidAmount: 0, balance: 0 } },
  );
}
