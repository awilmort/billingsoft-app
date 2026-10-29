import mongoose, { type Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { createOrganization } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { NoSequenceAvailableError, SequenceRangeError, createSequences } from './sequences.service';

useTestDatabase();

const clock = new TestClock(new Date('2026-10-28T20:00:00Z'));
const sequences = createSequences({ logger: pino({ level: 'silent' }), now: clock.now });
const RANGE = {
  documentType: '31',
  rangeStart: 1,
  rangeEnd: 100,
  expiresOn: '2028-12-31',
} as const;

let organizationId: Types.ObjectId;

beforeEach(async () => {
  organizationId = await createOrganization('131000001');
});

const inTenant = <T>(work: () => Promise<T>) => runWithTenant(organizationId, work);
const moveTo = (ambiente: 'testecf' | 'certecf' | 'ecf') =>
  Organization.updateOne({ _id: organizationId }, { ambiente });
const record = (range: Parameters<typeof sequences.record>[0] = RANGE) =>
  inTenant(() => sequences.record(range));
const list = () => inTenant(() => sequences.list());
const allocate = (environment?: 'testecf' | 'certecf' | 'ecf') =>
  inTenant(() =>
    mongoose.connection.transaction((session) => sequences.allocate('31', session, environment)),
  );

describe('ranges and the DGII environment', () => {
  it('records a range in the environment the Organization is in', async () => {
    const testecf = await record();
    await moveTo('certecf');
    const certecf = await record();

    expect(testecf.environment).toBe('testecf');
    expect(certecf.environment).toBe('certecf');
  });

  it('lets the same numbers be authorized in two environments, and refuses overlap within one', async () => {
    await record();
    await moveTo('certecf');

    await expect(record()).resolves.toBeDefined();
    await expect(record({ ...RANGE, rangeStart: 50, rangeEnd: 150 })).rejects.toThrow(
      SequenceRangeError,
    );
  });

  it('lists only the ranges of the Organization’s environment', async () => {
    await record();
    await moveTo('certecf');
    await record({ ...RANGE, rangeStart: 1_000, rangeEnd: 2_000 });

    expect((await list()).map(({ sequence }) => sequence.rangeStart)).toEqual([1_000]);

    await moveTo('testecf');
    expect((await list()).map(({ sequence }) => sequence.rangeStart)).toEqual([1]);
    await moveTo('ecf');
    expect(await list()).toEqual([]);
  });

  it('numbers a document from its environment’s ranges only', async () => {
    await record();
    await moveTo('certecf');
    await record({ ...RANGE, rangeStart: 1_000, rangeEnd: 2_000 });

    expect((await allocate()).number).toBe(1_000);
    // A caller that already knows the environment (a document being issued) says so.
    expect((await allocate('testecf')).number).toBe(1);
  });

  it('has no number for an environment where nothing was authorized', async () => {
    await record();
    await moveTo('ecf');

    await expect(allocate()).rejects.toThrow(NoSequenceAvailableError);
  });
});
