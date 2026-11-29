import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { TEST_TOTP_KEY, TestOutbox } from '../../test/app';
import { useTestDatabase } from '../../test/database';
import { LocalDataKeys } from '../../test/dataKeys';
import { FakeDgii } from '../../test/fakeDgii';
import { createIssuer } from '../../test/fixtures';
import { createCertificateCustody } from '../modules/certificates/certificateCustody';
import { DirectoryEntry } from '../modules/directory/directoryEntry.model';
import { billingAutorun } from '../modules/billing/autorun';
import { BillingCharge } from '../modules/billing/billingCharge.model';
import { Organization } from '../modules/organizations/organization.model';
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

  it('charges the cycles that have started when told billing runs here, and not otherwise', async () => {
    const outbox = new TestOutbox();
    const hotel = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000500',
      plan: 'pro',
      address: 'Calle 1',
      email: 'hotel@example.com',
      // Billed by hand: card customers pay in advance and have no charge of their own.
      billing: { manual: true },
    });
    await Organization.collection.updateOne(
      { _id: hotel._id },
      {
        $set: {
          createdAt: new Date('2026-10-01T12:00:00Z'),
          'contract.startedAt': new Date('2026-10-01T12:00:00Z'),
        },
      },
    );
    const config = { DGII_ENVIRONMENT: 'testecf' as const, TOTP_ENCRYPTION_KEY: TEST_TOTP_KEY };
    const deps = {
      emailSender: outbox,
      dataKeys: new LocalDataKeys(),
      now,
      fetch: new FakeDgii().fetch,
    };

    await startBackgroundJobs(config, logger, deps)();
    expect(await BillingCharge.countDocuments()).toBe(0);

    const stop = startBackgroundJobs(config, logger, {
      ...deps,
      billing: { appOrigin: 'http://app.test' },
    });
    await vi.waitFor(async () => expect(await BillingCharge.countDocuments()).toBe(1));
    await stop();

    expect((await BillingCharge.findOne())!.cycleStart).toBe('2026-10-01');
    expect(outbox.messages.map((message) => message.to)).toEqual(['hotel@example.com']);
  });
});

describe('the billing job and unpaid transfers', () => {
  it('locks an Organization whose charge is unpaid past its due date and the days of grace', async () => {
    const hotel = await Organization.create({
      razonSocial: 'Hotel',
      rnc: '131000500',
      plan: 'pro',
      email: 'hotel@example.com',
      billing: { manual: true },
    });
    await BillingCharge.create({
      organizationId: hotel._id,
      number: 'COB-000001',
      kind: 'monthly',
      period: '2026-09',
      lines: [{ kind: 'plan', description: 'Plan', amount: 800 }],
      subtotal: 800,
      tax: 'exempt',
      itbis: 0,
      total: 800,
      balance: 800,
      status: 'open',
      // Twelve days before the job’s clock.
      dueDate: '2026-10-10',
      createdBy: 'test',
    });

    const stop = startBackgroundJobs(
      { DGII_ENVIRONMENT: 'testecf', TOTP_ENCRYPTION_KEY: TEST_TOTP_KEY },
      logger,
      {
        emailSender: new TestOutbox(),
        dataKeys: new LocalDataKeys(),
        now,
        fetch: new FakeDgii().fetch,
        billing: { appOrigin: 'http://app.test' },
      },
    );
    await vi.waitFor(async () =>
      expect((await Organization.findById(hotel._id))!.lock).toMatchObject({ reason: 'overdue' }),
    );
    await stop();
  });
});

describe('billingAutorun', () => {
  it.each([
    ['production', undefined, true],
    ['production', 'false', false],
    ['production', 'true', true],
    ['development', undefined, false],
    ['development', 'true', true],
    ['test', undefined, false],
  ] as const)('on %s with BILLING_AUTORUN=%s is %s', (NODE_ENV, BILLING_AUTORUN, expected) => {
    expect(billingAutorun({ NODE_ENV, BILLING_AUTORUN })).toBe(expected);
  });
});
