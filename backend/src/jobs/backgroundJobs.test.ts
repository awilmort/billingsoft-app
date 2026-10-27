import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { TEST_TOTP_KEY, TestOutbox } from '../../test/app';
import { useTestDatabase } from '../../test/database';
import { LocalDataKeys } from '../../test/dataKeys';
import { FakeDgii } from '../../test/fakeDgii';
import { createIssuer } from '../../test/fixtures';
import { createCertificateCustody } from '../modules/certificates/certificateCustody';
import { DirectoryEntry } from '../modules/directory/directoryEntry.model';
import { startBackgroundJobs } from './backgroundJobs';

useTestDatabase();

const logger = pino({ level: 'silent' });
const now = () => new Date('2026-10-22T12:00:00Z');

describe('startBackgroundJobs', () => {
  it('refreshes the directory with BillingSoft’s own DGII session, and stops cleanly', async () => {
    const dataKeys = new LocalDataKeys();
    const dgii = new FakeDgii();
    const custody = createCertificateCustody({ dataKeys, logger, now });
    await createIssuer(custody, dgii, '131000001');
    dgii.lookups.set('consultadirectorio', [{ nombre: 'Emisor', rnc: '101000002' }]);

    const stop = startBackgroundJobs(
      {
        DGII_ENVIRONMENT: 'testecf',
        DGII_DIRECTORY_RNC: '131000001',
        TOTP_ENCRYPTION_KEY: TEST_TOTP_KEY,
      },
      logger,
      { emailSender: new TestOutbox(), dataKeys, now, fetch: dgii.fetch },
    );
    await vi.waitFor(async () => expect(await DirectoryEntry.countDocuments()).toBe(1));
    await stop();

    expect(dgii.callsTo('consultadirectorio').map((call) => call.rnc)).toEqual(['131000001']);
  });

  it('leaves the directory alone without DGII_DIRECTORY_RNC', async () => {
    const dgii = new FakeDgii();
    const warn = vi.spyOn(logger, 'warn');

    const stop = startBackgroundJobs(
      { DGII_ENVIRONMENT: 'testecf', TOTP_ENCRYPTION_KEY: TEST_TOTP_KEY },
      logger,
      {
        emailSender: new TestOutbox(),
        dataKeys: new LocalDataKeys(),
        now,
        fetch: dgii.fetch,
      },
    );
    await stop();

    expect(dgii.calls).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      'DGII_DIRECTORY_RNC is not set: the DGII directory cache is not refreshed',
    );
  });
});
