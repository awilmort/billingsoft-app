import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { createDgiiClient } from '../dgii/dgiiClient';
import { createDgiiSessions } from '../dgii/sessions';
import { createDirectory, DIRECTORY_MAX_AGE_MS, type Directory } from './directory.service';
import { DirectoryEntry } from './directoryEntry.model';

useTestDatabase();

const logger = pino({ level: 'silent' });

const listing = (rnc: string, name = `Emisor ${rnc}`) => ({
  nombre: name,
  rnc,
  urlRecepcion: `https://${rnc}.example.com/fe/recepcion`,
  urlAceptacion: `https://${rnc}.example.com/fe/aprobacioncomercial`,
  urlOpcional: null,
});

let clock: TestClock;
let dgii: FakeDgii;
let directory: Directory;
let organizationId: Types.ObjectId;

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-22T12:00:00Z'));
  dgii = new FakeDgii();
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  const sessions = createDgiiSessions({
    environment: 'testecf',
    custody,
    now: clock.now,
    fetch: dgii.fetch,
  });
  const client = createDgiiClient({ environment: 'testecf', sessions, fetch: dgii.fetch });
  directory = createDirectory({ environment: 'testecf', client, logger, now: clock.now });
  organizationId = (await createIssuer(custody, dgii, '131000001')).organizationId;
});

const refresh = () => runWithTenant(organizationId, directory.refresh);
const lookup = (rnc: string) => runWithTenant(organizationId, () => directory.lookup(rnc));
const cached = () => DirectoryEntry.find().sort({ rnc: 1 }).lean();

describe('refresh', () => {
  it('replaces the cache with DGII’s listing, dropping issuers DGII no longer lists', async () => {
    dgii.lookups.set('consultadirectorio', [listing('101000001'), listing('101000002')]);
    expect(await refresh()).toBe(2);

    clock.advance(60_000);
    dgii.lookups.set('consultadirectorio', [
      listing('101000002', 'Nuevo nombre'),
      listing('101000003'),
    ]);
    expect(await refresh()).toBe(2);

    expect(
      (await cached()).map(({ rnc, name, environment, refreshedAt }) => ({
        rnc,
        name,
        environment,
        refreshedAt,
      })),
    ).toEqual([
      { rnc: '101000002', name: 'Nuevo nombre', environment: 'testecf', refreshedAt: clock.now() },
      {
        rnc: '101000003',
        name: 'Emisor 101000003',
        environment: 'testecf',
        refreshedAt: clock.now(),
      },
    ]);
    expect(dgii.callsTo('consultadirectorio').map((call) => call.rnc)).toEqual([
      '131000001',
      '131000001',
    ]);
  });

  it('keeps the cache when DGII lists nobody', async () => {
    dgii.lookups.set('consultadirectorio', [listing('101000001')]);
    await refresh();
    dgii.lookups.set('consultadirectorio', []);

    expect(await refresh()).toBe(0);
    expect(await cached()).toHaveLength(1);
  });
});

describe('lookup', () => {
  beforeEach(async () => {
    dgii.lookups.set('consultadirectorio', [listing('101000001')]);
    await refresh();
    dgii.calls.length = 0;
  });

  it('answers from the cache, without asking DGII, while the entry is recent', async () => {
    clock.advance(DIRECTORY_MAX_AGE_MS - 1);

    expect(await lookup('101000001')).toMatchObject({
      rnc: '101000001',
      receptionUrl: 'https://101000001.example.com/fe/recepcion',
      approvalUrl: 'https://101000001.example.com/fe/aprobacioncomercial',
    });
    expect(dgii.calls).toEqual([]);
  });

  it('asks DGII about an issuer it does not hold, and keeps the answer', async () => {
    dgii.lookups.set('consultadirectorio', [listing('101000009')]);

    expect(await lookup('101000009')).toMatchObject({ rnc: '101000009', name: 'Emisor 101000009' });
    expect(await lookup('101000009')).toMatchObject({ rnc: '101000009' });
    expect(dgii.callsTo('consultadirectorio')).toEqual([
      expect.objectContaining({
        path: 'consultas/obtenerdirectorioporrnc',
        query: { RNC: '101000009' },
      }),
    ]);
  });

  it('checks an entry that outlived a failed refresh with DGII, and forgets one DGII dropped', async () => {
    clock.advance(DIRECTORY_MAX_AGE_MS);
    dgii.lookups.set('consultadirectorio', []);

    expect(await lookup('101000001')).toBeUndefined();
    expect(dgii.callsTo('consultadirectorio')).toHaveLength(1);
    expect(await cached()).toEqual([]);
  });
});
