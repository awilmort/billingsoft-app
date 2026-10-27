import mongoose, { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { EcfDocument } from './ecfDocument.model';
import { RetentionError, retainUntil } from './retention';

useTestDatabase();

const ORG = new Types.ObjectId();
const logger = pino({ level: 'silent' });

let documentId: Types.ObjectId;

beforeEach(async () => {
  const document = await runWithTenant(ORG, () =>
    EcfDocument.create({
      documentType: '31',
      encf: 'E310000000001',
      sequenceId: new Types.ObjectId(),
      issuedOn: '2026-10-22',
      buyerName: 'Hotel Ejemplo, S.A.',
      total: new Types.Decimal128('2950.00'),
      securityCode: 'Ab3x+Z',
      fileName: '131000001E310000000001.xml',
      xml: '<ECF>…</ECF>',
      statusChangedAt: new Date(),
      retainUntil: retainUntil('2026-10-22'),
      issuedBy: 'user:test',
    }),
  );
  documentId = document._id;
});

const stillStored = async () =>
  (await mongoose.connection.db!.collection('ecfdocuments').countDocuments({ _id: documentId })) ===
  1;

describe('a stored document', () => {
  it.each([
    ['deleteOne', () => EcfDocument.deleteOne({ _id: documentId })],
    ['deleteMany', () => EcfDocument.deleteMany({})],
    ['findOneAndDelete', () => EcfDocument.findOneAndDelete({ _id: documentId })],
    ['findByIdAndDelete', () => EcfDocument.findByIdAndDelete(documentId)],
    [
      'a document’s own deleteOne',
      async () => (await EcfDocument.findById(documentId))!.deleteOne(),
    ],
    ['replaceOne', () => EcfDocument.replaceOne({ _id: documentId }, { xml: '<ECF/>' })],
    [
      'findOneAndReplace',
      () => EcfDocument.findOneAndReplace({ _id: documentId }, { xml: '<ECF/>' }),
    ],
    ['bulkWrite', () => EcfDocument.bulkWrite([{ deleteOne: { filter: { _id: documentId } } }])],
  ] as [string, () => PromiseLike<unknown>][])(
    'cannot be deleted or replaced with %s, even across Organizations',
    async (_case, operation) => {
      await expect(runWithTenant(ORG, operation)).rejects.toThrow();
      await expect(
        runAsPlatform({ reason: 'test', actor: 'system:test', logger }, operation),
      ).rejects.toThrow();
      expect(await stillStored()).toBe(true);
    },
  );

  it.each([
    ['its XML', { $set: { xml: '<ECF>otro</ECF>' } }],
    ['its e-NCF', { encf: 'E310000000002' }],
    ['its retention', { $set: { retainUntil: new Date('2027-01-01') } }],
    ['a nested path', { $set: { 'total.value': 1 } }],
    ['by unsetting', { $unset: { summaryXml: 1 } }],
  ])('keeps %s', async (_case, update) => {
    await expect(
      runWithTenant(ORG, () => EcfDocument.updateOne({ _id: documentId }, update)),
    ).rejects.toThrow(RetentionError);
    await expect(
      runWithTenant(ORG, () => EcfDocument.findOneAndUpdate({ _id: documentId }, update)),
    ).rejects.toThrow(RetentionError);
  });

  it('keeps its XML when saved after a change', async () => {
    const document = await runWithTenant(ORG, () => EcfDocument.findById(documentId));
    document!.xml = '<ECF>otro</ECF>';

    await expect(runWithTenant(ORG, () => document!.save())).rejects.toThrow(RetentionError);
  });

  it('changes its status, and only that', async () => {
    await runWithTenant(ORG, () =>
      EcfDocument.updateOne(
        { _id: documentId },
        { $set: { status: 'in_process', statusChangedAt: new Date() } },
      ),
    );

    expect((await runWithTenant(ORG, () => EcfDocument.findById(documentId)))!.status).toBe(
      'in_process',
    );
  });
});

describe('retainUntil', () => {
  it('is 10 years after the issue date', () => {
    expect(retainUntil('2026-10-22')).toEqual(new Date('2036-10-22T00:00:00Z'));
    expect(retainUntil('2028-02-29')).toEqual(new Date('2038-03-01T00:00:00Z'));
  });
});
