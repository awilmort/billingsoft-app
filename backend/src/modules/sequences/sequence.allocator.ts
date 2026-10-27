import type { ClientSession, Types } from 'mongoose';
import { Sequence } from './sequence.model';

/** Why a sequence could not hand out a number. */
export type SequenceUnavailableReason = 'not_found' | 'cancelled' | 'expired' | 'exhausted';

export class SequenceUnavailableError extends Error {
  constructor(readonly reason: SequenceUnavailableReason) {
    super(`Sequence cannot allocate a number: ${reason}`);
    this.name = 'SequenceUnavailableError';
  }
}

/**
 * Hands out the next number of an authorized e-NCF range (implementation plan 0.3).
 *
 * One conditional atomic update: the filter itself requires the range to be active, unexpired and
 * not exhausted, so two concurrent callers can never both pass a check and then both take the last
 * number. It must run inside the transaction that inserts the document being numbered (`session`):
 * if that insert fails, the transaction aborts and the number is not consumed. A number consumed by
 * a document that is later abandoned is annulled via ANECF (Phase 4.2), never reused.
 *
 * Numbers cancelled at DGII before allocation (`annulled`) are skipped: the counter jumps past
 * them and allocation tries again.
 *
 * Tenant-scoped like every Sequence query: another Organization's sequence is `not_found`.
 */
export async function allocateSequenceNumber(
  sequenceId: Types.ObjectId,
  session: ClientSession,
  now: Date = new Date(),
): Promise<number> {
  if (!session.inTransaction()) {
    throw new Error(
      'allocateSequenceNumber must run inside the transaction that stores the document',
    );
  }

  const before = await Sequence.findOneAndUpdate(
    {
      _id: sequenceId,
      status: 'active',
      // Types 32 and 34 have no expiry.
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }],
      $expr: { $lte: ['$next', '$rangeEnd'] },
    },
    { $inc: { next: 1 } },
    { session, returnDocument: 'before', projection: { next: 1, annulled: 1 } },
  );
  if (!before) throw new SequenceUnavailableError(await refusalReason(sequenceId, session, now));

  const annulled = before.annulled.find(({ from, to }) => from <= before.next && before.next <= to);
  if (!annulled) return before.next;
  // `$max`: a concurrent allocation may already have jumped as far, or further.
  await Sequence.updateOne({ _id: sequenceId }, { $max: { next: annulled.to + 1 } }, { session });
  return allocateSequenceNumber(sequenceId, session, now);
}

/** Why the conditional update matched nothing. A diagnostic read only: the decision is already made. */
async function refusalReason(
  sequenceId: Types.ObjectId,
  session: ClientSession,
  now: Date,
): Promise<SequenceUnavailableReason> {
  const sequence = await Sequence.findById(sequenceId, { status: 1, expiresAt: 1 }, { session });
  if (!sequence) return 'not_found';
  if (sequence.status !== 'active') return 'cancelled';
  if (sequence.expiresAt && sequence.expiresAt <= now) return 'expired';
  return 'exhausted';
}
