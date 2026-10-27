import { setTimeout as sleep } from 'node:timers/promises';
import mongoose, { model, Schema, Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../test/database';
import {
  findOrganizationsWithWork,
  getTenantContext,
  MissingTenantContextError,
  runAsPlatform,
  runWithTenant,
  TenantIsolationError,
} from './tenantContext';
import { tenantScopedPlugin, type TenantOwned } from './tenantScopedPlugin';

// A tenant-owned model for exercising the plugin on its own, with a compound unique index the way
// real tenant models declare them.
const thingSchema = new Schema({ code: { type: String, required: true }, label: String });
thingSchema.plugin(tenantScopedPlugin);
thingSchema.index({ organizationId: 1, code: 1 }, { unique: true });
const Thing = model<{ code: string; label?: string } & TenantOwned>('Thing', thingSchema);

useTestDatabase();

const ORG_A = new Types.ObjectId();
const ORG_B = new Types.ObjectId();
const logger = pino({ level: 'silent' });
const platform = { reason: 'test', actor: 'system:test', logger };

const asA = <T>(fn: () => T | PromiseLike<T>) => runWithTenant(ORG_A, fn);
const asB = <T>(fn: () => T | PromiseLike<T>) => runWithTenant(ORG_B, fn);
const asPlatform = <T>(fn: () => T | PromiseLike<T>) => runAsPlatform(platform, fn);

let thingA: InstanceType<typeof Thing>;
let thingB: InstanceType<typeof Thing>;

beforeEach(async () => {
  thingA = await asA(() => Thing.create({ code: 'a-1', label: 'A' }));
  thingB = await asB(() => Thing.create({ code: 'b-1', label: 'B' }));
});

/** Every stored document, read through the driver so the plugin cannot affect what is seen. */
async function storedDocuments() {
  return mongoose.connection
    .db!.collection<{ code: string; label?: string; organizationId: Types.ObjectId }>('things')
    .find({})
    .sort({ code: 1 })
    .toArray();
}

describe('creating documents in tenant context', () => {
  it("stamps the context's Organization", () => {
    expect(thingA.organizationId.equals(ORG_A)).toBe(true);
    expect(thingB.organizationId.equals(ORG_B)).toBe(true);
  });

  it('refuses a document that names another Organization', async () => {
    await expect(asA(() => Thing.create({ code: 'x', organizationId: ORG_B }))).rejects.toThrow(
      TenantIsolationError,
    );
  });

  it('stamps and checks every document of insertMany', async () => {
    const inserted = await asA(() => Thing.insertMany([{ code: 'a-2' }, { code: 'a-3' }]));
    expect(inserted.map((doc) => String(doc.organizationId))).toEqual([
      String(ORG_A),
      String(ORG_A),
    ]);

    await expect(
      asA(() => Thing.insertMany([{ code: 'a-4' }, { code: 'b-2', organizationId: ORG_B }])),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('applies unique indexes per Organization', async () => {
    // The same code in another Organization is fine; twice in one is not.
    await expect(asB(() => Thing.create({ code: 'a-1' }))).resolves.toBeDefined();
    await expect(asA(() => Thing.create({ code: 'a-1' }))).rejects.toThrow(/duplicate key/);
  });

  it('upserts into the context Organization', async () => {
    await asA(() => Thing.updateOne({ code: 'new' }, { label: 'upserted' }, { upsert: true }));

    const upserted = (await storedDocuments()).find((doc) => doc.code === 'new');
    expect(String(upserted?.organizationId)).toBe(String(ORG_A));
  });
});

describe('reading in tenant context', () => {
  it('find, findOne, findById and exists see only the own Organization', async () => {
    expect((await asA(() => Thing.find())).map((doc) => doc.code)).toEqual(['a-1']);
    expect(await asA(() => Thing.findOne({ code: 'b-1' }))).toBeNull();
    expect(await asA(() => Thing.findById(thingB._id))).toBeNull();
    expect(await asA(() => Thing.exists({ _id: thingB._id }))).toBeNull();
    expect((await asB(() => Thing.findById(thingB._id)))?.code).toBe('b-1');
  });

  it('cannot widen the scope with an explicit organizationId filter', async () => {
    expect(await asA(() => Thing.find({ organizationId: ORG_B }))).toEqual([]);
  });

  it('countDocuments and distinct see only the own Organization', async () => {
    expect(await asA(() => Thing.countDocuments())).toBe(1);
    expect(await asA(() => Thing.distinct('code'))).toEqual(['a-1']);
  });

  it('aggregate is scoped by a leading $match', async () => {
    const result = await asA(() => Thing.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]));
    expect(result).toEqual([{ _id: null, n: 1 }]);
  });

  it.each([
    [
      '$lookup',
      [{ $lookup: { from: 'things', localField: 'code', foreignField: 'code', as: 'x' } }],
    ],
    ['$unionWith', [{ $unionWith: { coll: 'things' } }]],
    ['$out', [{ $out: 'copied' }]],
    [
      '$lookup nested in $facet',
      [{ $facet: { joined: [{ $lookup: { from: 'things', pipeline: [], as: 'x' } }] } }],
    ],
  ])('aggregate refuses %s, which reads or writes outside the scope', async (_name, pipeline) => {
    await expect(asA(() => Thing.aggregate(pipeline as mongoose.PipelineStage[]))).rejects.toThrow(
      TenantIsolationError,
    );
  });

  it('estimatedDocumentCount is refused (it cannot be filtered)', async () => {
    await expect(asA(() => Thing.estimatedDocumentCount())).rejects.toThrow(TenantIsolationError);
  });

  it('works when the callback returns an unexecuted query', async () => {
    // Queries are lazy: the context must still be active when this one finally executes.
    const docs = await runWithTenant(ORG_A, () => Thing.find());
    expect(docs).toHaveLength(1);
  });
});

describe('writing in tenant context', () => {
  it("updateOne and updateMany cannot touch another Organization's documents", async () => {
    const one = await asA(() => Thing.updateOne({ _id: thingB._id }, { label: 'hacked' }));
    const many = await asA(() => Thing.updateMany({}, { label: 'mine' }));

    expect(one.matchedCount).toBe(0);
    expect(many.matchedCount).toBe(1);
    expect((await storedDocuments()).map((doc) => doc.label)).toEqual(['mine', 'B']);
  });

  it('cannot move a document to another Organization', async () => {
    await asA(() => Thing.updateOne({ _id: thingA._id }, { $set: { organizationId: ORG_B } }));
    await asA(() =>
      Thing.findOneAndUpdate({ _id: thingA._id }, { organizationId: ORG_B, label: 'moved?' }),
    );

    const stored = (await storedDocuments()).find((doc) => doc.code === 'a-1');
    expect(String(stored?.organizationId)).toBe(String(ORG_A));
    expect(stored?.label).toBe('moved?');
  });

  it("findOneAndUpdate and findOneAndDelete return null for another Organization's document", async () => {
    expect(await asA(() => Thing.findOneAndUpdate({ _id: thingB._id }, { label: 'x' }))).toBeNull();
    expect(await asA(() => Thing.findOneAndDelete({ _id: thingB._id }))).toBeNull();
    expect(await storedDocuments()).toHaveLength(2);
  });

  it('deleteOne and deleteMany delete only the own Organization', async () => {
    expect((await asA(() => Thing.deleteOne({ _id: thingB._id }))).deletedCount).toBe(0);
    expect((await asA(() => Thing.deleteMany({}))).deletedCount).toBe(1);
    expect((await storedDocuments()).map((doc) => doc.code)).toEqual(['b-1']);
  });

  it('a document deletes itself only within its own Organization', async () => {
    const own = await asA(() => Thing.findById(thingA._id));
    await asA(() => own!.deleteOne());
    expect((await storedDocuments()).map((doc) => doc.code)).toEqual(['b-1']);
  });

  it('replaceOne keeps the Organization and refuses a replacement naming another', async () => {
    await asA(() => Thing.replaceOne({ _id: thingA._id }, { code: 'a-1', label: 'replaced' }));
    const replaced = (await storedDocuments()).find((doc) => doc.code === 'a-1');
    expect(String(replaced?.organizationId)).toBe(String(ORG_A));
    expect(replaced?.label).toBe('replaced');

    await expect(
      asA(() => Thing.replaceOne({ _id: thingA._id }, { code: 'a-1', organizationId: ORG_B })),
    ).rejects.toThrow(TenantIsolationError);
    expect(
      (await asA(() => Thing.replaceOne({ _id: thingB._id }, { code: 'z' }))).matchedCount,
    ).toBe(0);
  });

  it('findOneAndReplace cannot reach another Organization', async () => {
    expect(await asA(() => Thing.findOneAndReplace({ _id: thingB._id }, { code: 'z' }))).toBeNull();
    expect((await storedDocuments()).map((doc) => doc.code)).toEqual(['a-1', 'b-1']);
  });

  it("refuses to save a document loaded in another Organization's context", async () => {
    const loadedInA = await asA(() => Thing.findById(thingA._id));
    loadedInA!.label = 'changed in B';

    await expect(asB(() => loadedInA!.save())).rejects.toThrow(TenantIsolationError);
    await expect(asA(() => loadedInA!.save())).resolves.toBeDefined();
  });

  it('bulkWrite is refused (it cannot be scoped)', async () => {
    await expect(asA(() => Thing.bulkWrite([{ deleteMany: { filter: {} } }]))).rejects.toThrow(
      TenantIsolationError,
    );
    expect(await storedDocuments()).toHaveLength(2);
  });
});

describe('without a context', () => {
  const operations: [string, () => PromiseLike<unknown>][] = [
    ['find', () => Thing.find()],
    ['findOne', () => Thing.findOne()],
    ['countDocuments', () => Thing.countDocuments()],
    ['distinct', () => Thing.distinct('code')],
    ['updateMany', () => Thing.updateMany({}, { label: 'x' })],
    ['deleteMany', () => Thing.deleteMany({})],
    ['aggregate', () => Thing.aggregate([{ $match: {} }])],
    ['create', () => Thing.create({ code: 'x', organizationId: ORG_A })],
    ['insertMany', () => Thing.insertMany([{ code: 'x', organizationId: ORG_A }])],
    ['bulkWrite', () => Thing.bulkWrite([{ deleteMany: { filter: {} } }])],
    ['estimatedDocumentCount', () => Thing.estimatedDocumentCount()],
  ];

  it.each(operations)(
    '%s throws instead of touching every Organization',
    async (_name, operation) => {
      await expect(Promise.resolve().then(() => operation())).rejects.toThrow(
        MissingTenantContextError,
      );
      expect(await storedDocuments()).toHaveLength(2);
    },
  );
});

describe('platform mode', () => {
  it('sees every Organization', async () => {
    expect((await asPlatform(() => Thing.find().sort({ code: 1 }))).map((doc) => doc.code)).toEqual(
      ['a-1', 'b-1'],
    );
    expect(await asPlatform(() => Thing.estimatedDocumentCount())).toBe(2);
  });

  it('requires new documents to name their Organization explicitly', async () => {
    await expect(asPlatform(() => Thing.create({ code: 'p-1' }))).rejects.toThrow(/organizationId/);
    const created = await asPlatform(() => Thing.create({ code: 'p-1', organizationId: ORG_B }));
    expect(String(created.organizationId)).toBe(String(ORG_B));
  });

  it('logs every entry with its actor and reason', async () => {
    const info = vi.spyOn(logger, 'info');
    await runAsPlatform({ reason: 'list organizations', actor: 'system:poller', logger }, () =>
      Thing.countDocuments(),
    );
    expect(info).toHaveBeenCalledWith(
      { audit: 'platform_mode', actor: 'system:poller', reason: 'list organizations' },
      'Entering platform mode',
    );
  });
});

describe('findOrganizationsWithWork', () => {
  const scope = { reason: 'find things due', actor: 'system:poller', logger };

  it('reads across Organizations, logging an empty lookup at debug level only', async () => {
    const info = vi.spyOn(logger, 'info');
    const debug = vi.spyOn(logger, 'debug');

    const ids = await findOrganizationsWithWork(scope, () =>
      Thing.distinct('organizationId', { code: 'nothing-matches' }),
    );

    expect(ids).toEqual([]);
    expect(debug).toHaveBeenCalledWith(
      { audit: 'platform_mode', actor: 'system:poller', reason: 'find things due' },
      'Entering platform mode',
    );
    expect(info).not.toHaveBeenCalled();
  });

  it('logs at info level, with how many, when it finds Organizations', async () => {
    await runWithTenant(ORG_A, () => Thing.create({ code: 'due' }));
    await runWithTenant(ORG_B, () => Thing.create({ code: 'due' }));
    const info = vi.spyOn(logger, 'info');

    const ids = await findOrganizationsWithWork(scope, () =>
      Thing.distinct('organizationId', { code: 'due' }),
    );

    expect(ids.map(String).sort()).toEqual([String(ORG_A), String(ORG_B)].sort());
    expect(info).toHaveBeenCalledWith(
      {
        audit: 'platform_mode',
        actor: 'system:poller',
        reason: 'find things due',
        organizations: 2,
      },
      'Platform-mode lookup found Organizations with work',
    );
  });

  it('still refuses tenant-scoped queries outside it, like any platform lookup', async () => {
    await expect(Thing.distinct('organizationId', {})).rejects.toThrow(/tenant context/);
  });
});

describe('concurrent contexts', () => {
  it('parallel work for different Organizations never observes the other context', async () => {
    const runs = Array.from({ length: 40 }, (_, i) => {
      const organizationId = i % 2 === 0 ? ORG_A : ORG_B;
      return runWithTenant(organizationId, async () => {
        // Interleave with the other runs at several await points.
        await sleep(Math.random() * 10);
        const docs = await Thing.find();
        await sleep(Math.random() * 10);
        const context = getTenantContext();
        return {
          expected: String(organizationId),
          context: context?.kind === 'tenant' ? String(context.organizationId) : null,
          seen: docs.map((doc) => String(doc.organizationId)),
        };
      });
    });

    for (const { expected, context, seen } of await Promise.all(runs)) {
      expect(context).toBe(expected);
      expect(seen).toEqual([expected]);
    }
  });
});
