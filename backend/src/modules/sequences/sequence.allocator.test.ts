import { ECF_TYPE_RULES, ECF_TYPES } from '@billingsoft/shared';
import mongoose, { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { runWithTenant } from '../../tenancy/tenantContext';
import { allocateSequenceNumber, SequenceUnavailableError } from './sequence.allocator';
import { Sequence } from './sequence.model';

useTestDatabase();

const ORG_A = new Types.ObjectId();
const ORG_B = new Types.ObjectId();
const NEXT_YEAR = `${new Date().getFullYear() + 1}-12-31`;

function createSequence(
  organizationId: Types.ObjectId,
  fields: Partial<{ rangeStart: number; rangeEnd: number; next: number; expiresOn: string }> = {},
) {
  const rangeStart = fields.rangeStart ?? 1;
  return runWithTenant(organizationId, () =>
    Sequence.create({
      documentType: '31',
      rangeStart,
      rangeEnd: fields.rangeEnd ?? 1_000,
      next: fields.next ?? rangeStart,
      expiresOn: fields.expiresOn ?? NEXT_YEAR,
    }),
  );
}

/** One allocation in its own transaction, the way document creation will run it. */
function allocate(organizationId: Types.ObjectId, sequenceId: Types.ObjectId, now?: Date) {
  return runWithTenant(organizationId, () =>
    mongoose.connection.transaction((session) => allocateSequenceNumber(sequenceId, session, now)),
  );
}

function reasonOf(promise: Promise<unknown>) {
  return promise.then(
    () => 'allocated',
    (err: unknown) => (err instanceof SequenceUnavailableError ? err.reason : err),
  );
}

function storedNext(sequenceId: Types.ObjectId) {
  return runWithTenant(ORG_A, async () => (await Sequence.findById(sequenceId))?.next);
}

describe('allocateSequenceNumber', () => {
  it('hands out consecutive numbers from the start of the range', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 501 });

    expect(await allocate(ORG_A, sequence._id)).toBe(501);
    expect(await allocate(ORG_A, sequence._id)).toBe(502);
    expect(await allocate(ORG_A, sequence._id)).toBe(503);
  });

  it('gives N parallel allocations exactly N unique, gap-free numbers', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 100 });
    const parallel = 50;

    const numbers = await Promise.all(
      Array.from({ length: parallel }, () => allocate(ORG_A, sequence._id)),
    );

    const sorted = [...numbers].sort((a, b) => a - b);
    expect(sorted).toEqual(Array.from({ length: parallel }, (_, i) => 100 + i));
    expect(await storedNext(sequence._id)).toBe(100 + parallel);
  });

  it('lets exactly the remaining count through when parallel demand exceeds the range', async () => {
    // Numbers 6..10 remain.
    const sequence = await createSequence(ORG_A, { rangeStart: 1, rangeEnd: 10, next: 6 });

    const outcomes = await Promise.allSettled(
      Array.from({ length: 20 }, () => allocate(ORG_A, sequence._id)),
    );

    const allocated = outcomes
      .filter((outcome) => outcome.status === 'fulfilled')
      .map((outcome) => outcome.value)
      .sort((a, b) => a - b);
    const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(allocated).toEqual([6, 7, 8, 9, 10]);
    expect(refused).toHaveLength(15);
    for (const outcome of refused) {
      expect(outcome.reason).toBeInstanceOf(SequenceUnavailableError);
      expect((outcome.reason as SequenceUnavailableError).reason).toBe('exhausted');
    }
    expect(await storedNext(sequence._id)).toBe(11);
  });

  it('refuses an exhausted range without moving its counter', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 1, rangeEnd: 3, next: 4 });

    expect(await reasonOf(allocate(ORG_A, sequence._id))).toBe('exhausted');
    expect(await storedNext(sequence._id)).toBe(4);
  });

  it('refuses an expired range, from the end of its last day in Dominican time', async () => {
    const sequence = await createSequence(ORG_A, { expiresOn: '2026-12-31' });
    const endOfDay = new Date('2027-01-01T04:00:00Z'); // midnight in Santo Domingo (UTC-4)

    expect(await reasonOf(allocate(ORG_A, sequence._id, endOfDay))).toBe('expired');
    expect(await allocate(ORG_A, sequence._id, new Date(endOfDay.getTime() - 1))).toBe(1);
  });

  it('never expires a range of a type without expiry (32, 34)', async () => {
    const sequence = await runWithTenant(ORG_A, () =>
      Sequence.create({ documentType: '32', rangeStart: 1, rangeEnd: 10, next: 1 }),
    );

    expect(await allocate(ORG_A, sequence._id, new Date('2099-01-01T00:00:00Z'))).toBe(1);
  });

  it('skips numbers cancelled at DGII before they were allocated', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 1, rangeEnd: 10 });
    await runWithTenant(ORG_A, () =>
      Sequence.updateOne(
        { _id: sequence._id },
        {
          $push: {
            annulled: {
              $each: [
                { from: 2, to: 4 },
                { from: 6, to: 6 },
              ],
            },
          },
        },
      ),
    );

    const numbers = [];
    for (let i = 0; i < 5; i++) numbers.push(await allocate(ORG_A, sequence._id));

    expect(numbers).toEqual([1, 5, 7, 8, 9]);
    expect(await reasonOf(allocate(ORG_A, sequence._id))).toBe('allocated');
    expect(await reasonOf(allocate(ORG_A, sequence._id))).toBe('exhausted');
  });

  it('skips cancelled numbers under parallel allocation too, handing each number out once', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 1, rangeEnd: 30 });
    await runWithTenant(ORG_A, () =>
      Sequence.updateOne({ _id: sequence._id }, { $push: { annulled: { from: 3, to: 12 } } }),
    );

    const numbers = await Promise.all(
      Array.from({ length: 20 }, () => allocate(ORG_A, sequence._id)),
    );

    expect([...numbers].sort((a, b) => a - b)).toEqual([
      1,
      2,
      ...Array.from({ length: 18 }, (_, i) => 13 + i),
    ]);
  });

  it('refuses a cancelled range', async () => {
    const sequence = await createSequence(ORG_A);
    await runWithTenant(ORG_A, () =>
      Sequence.updateOne({ _id: sequence._id }, { status: 'cancelled' }),
    );

    expect(await reasonOf(allocate(ORG_A, sequence._id))).toBe('cancelled');
  });

  it('consumes no number when the transaction aborts (the document insert fails)', async () => {
    const sequence = await createSequence(ORG_A, { rangeStart: 7 });

    const failedInsert = runWithTenant(ORG_A, () =>
      mongoose.connection.transaction(async (session) => {
        expect(await allocateSequenceNumber(sequence._id, session)).toBe(7);
        throw new Error('document insert failed');
      }),
    );

    await expect(failedInsert).rejects.toThrow('document insert failed');
    expect(await storedNext(sequence._id)).toBe(7);
    expect(await allocate(ORG_A, sequence._id)).toBe(7);
  });

  it('refuses to run outside a transaction', async () => {
    const sequence = await createSequence(ORG_A);
    const session = await mongoose.startSession();
    try {
      await expect(
        runWithTenant(ORG_A, () => allocateSequenceNumber(sequence._id, session)),
      ).rejects.toThrow(/inside the transaction/);
    } finally {
      await session.endSession();
    }
    expect(await storedNext(sequence._id)).toBe(1);
  });

  it("treats another Organization's sequence as not found and leaves it untouched", async () => {
    const sequence = await createSequence(ORG_A);

    expect(await reasonOf(allocate(ORG_B, sequence._id))).toBe('not_found');
    expect(await storedNext(sequence._id)).toBe(1);
  });

  it('reports an unknown sequence as not found', async () => {
    expect(await reasonOf(allocate(ORG_A, new Types.ObjectId()))).toBe('not_found');
  });
});

describe('Sequence validation', () => {
  it('rejects a range whose end is below its start', async () => {
    await expect(createSequence(ORG_A, { rangeStart: 10, rangeEnd: 5 })).rejects.toThrow(
      /rangeEnd/,
    );
  });

  it('rejects a next number outside the range', async () => {
    await expect(createSequence(ORG_A, { rangeStart: 10, rangeEnd: 20, next: 9 })).rejects.toThrow(
      /next/,
    );
    await expect(createSequence(ORG_A, { rangeStart: 10, rangeEnd: 20, next: 22 })).rejects.toThrow(
      /next/,
    );
  });

  it.each(ECF_TYPES)(
    'gives a type %s range an expiry date exactly when its type’s ranges expire',
    async (documentType) => {
      const create = (expiresOn?: string) =>
        runWithTenant(ORG_A, () =>
          Sequence.create({ documentType, rangeStart: 1, rangeEnd: 9, next: 1, expiresOn }),
        );
      const [right, wrong] = ECF_TYPE_RULES[documentType].sequenceExpires
        ? ['2027-12-31', undefined]
        : [undefined, '2027-12-31'];

      await expect(create(wrong)).rejects.toThrow(/expiresOn/);
      await expect(create(right)).resolves.toMatchObject({ documentType });
    },
  );

  it('rejects a number beyond the 10 digits an e-NCF holds', async () => {
    await expect(createSequence(ORG_A, { rangeEnd: 10_000_000_000 })).rejects.toThrow(/rangeEnd/);
  });
});
