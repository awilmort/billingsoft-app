import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestOutbox } from '../../../test/app';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { User } from '../users/user.model';
import { createCertificateCustody } from './certificateCustody';
import { dueWarning, createExpiryWarnings } from './expiryWarnings';
import { userActor } from '../../lib/actor';

useTestDatabase();

const DAY = 24 * 60 * 60 * 1000;
const logger = pino({ level: 'silent' });
/** The test certificates are valid from 2026-10-06 for a year (test/certificates.ts). */
let now = new Date('2026-10-06T12:00:00Z');

let outbox: TestOutbox;
let organizationId: Types.ObjectId;
let validTo: Date;
let warnings: ReturnType<typeof createExpiryWarnings>;

beforeEach(async () => {
  now = new Date('2026-10-06T12:00:00Z');
  outbox = new TestOutbox();
  warnings = createExpiryWarnings({ emailSender: outbox, logger, now: () => now });
  organizationId = await createOrganization('131000001', 'Alfa SRL');
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: () => now,
  });
  const owner = await createUser('dueno@example.com');
  await addMembership(owner, organizationId, await createRole(organizationId, 'admin', []), {
    isOrgOwner: true,
  });
  const manager = await createUser('contadora@example.com');
  await addMembership(
    manager,
    organizationId,
    await createRole(organizationId, 'cert', ['billing.certificates.manage']),
  );
  const viewer = await createUser('lector@example.com');
  await addMembership(
    viewer,
    organizationId,
    await createRole(organizationId, 'lector', ['billing.invoices.view']),
  );
  const fixture = createTestP12();
  const uploaded = await runWithTenant(organizationId, () =>
    custody.upload({ p12: fixture.p12, password: TEST_P12_PASSWORD, uploadedBy: userActor(owner) }),
  );
  validTo = uploaded.validTo;
});

const sendAt = (daysBeforeExpiry: number) => {
  now = new Date(validTo.getTime() - daysBeforeExpiry * DAY);
  return warnings.sendDue();
};
const recipients = () => outbox.messages.map((message) => message.to).sort();

describe('dueWarning', () => {
  it.each([
    [90, undefined],
    [60, 60],
    [45, 60],
    [29, 30],
    [10, 14],
    [6.5, 7],
    [0.5, 1],
    [-1, 0],
  ])('at %s days before expiry the threshold is %s', (days, threshold) => {
    const validTo = new Date('2027-01-01T00:00:00Z');
    expect(dueWarning(validTo, new Date(validTo.getTime() - days * DAY))).toBe(threshold);
  });
});

describe('certificate expiry warnings', () => {
  it('say nothing while the expiry is further than 60 days off', async () => {
    expect(await sendAt(120)).toBe(0);
    expect(outbox.messages).toEqual([]);
  });

  it('e-mail the owner and whoever manages the certificate, but not other users', async () => {
    expect(await sendAt(59)).toBe(2);

    expect(recipients()).toEqual(['contadora@example.com', 'dueno@example.com']);
    expect(outbox.messages[0]!.subject).toContain('Alfa SRL');
    expect(outbox.messages[0]!.text).toContain('no se podrán firmar');
  });

  it('send each threshold once, then the next, then one when it has expired', async () => {
    await sendAt(59);
    await sendAt(58); // same threshold again
    expect(outbox.messages).toHaveLength(2);

    await sendAt(29);
    await sendAt(0.5);
    expect(outbox.messages).toHaveLength(6);
    await sendAt(-2);
    expect(outbox.messages).toHaveLength(8);
    expect(outbox.messages.at(-1)!.subject).toContain('está vencido');
    await sendAt(-3);
    expect(outbox.messages).toHaveLength(8);
  });

  it('skip deactivated users, and try again if sending fails', async () => {
    await User.updateOne({ email: 'contadora@example.com' }, { isActive: false });
    outbox.send = () => Promise.reject(new Error('mail down'));
    expect(await sendAt(59)).toBe(0);
    expect(outbox.messages).toEqual([]);

    outbox.send = TestOutbox.prototype.send.bind(outbox);
    expect(await sendAt(59)).toBe(1);
    expect(recipients()).toEqual(['dueno@example.com']);
  });
});

describe('certificate expiry warnings, for software that follows the certificate through the API', () => {
  const emit = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    emit.mockClear();
    warnings = createExpiryWarnings({
      emailSender: outbox,
      events: { emit },
      logger,
      now: () => now,
    });
  });

  it('tell the webhook each threshold once, with the days left', async () => {
    await sendAt(59);
    await sendAt(58);
    await sendAt(29);

    expect(emit.mock.calls).toEqual([
      ['certificate.expiring', { validTo: validTo.toISOString(), daysLeft: 60, expired: false }],
      ['certificate.expiring', { validTo: validTo.toISOString(), daysLeft: 30, expired: false }],
    ]);
  });

  it('tell only the webhook about a partner’s customer: BillingSoft does not e-mail it', async () => {
    const partnerId = await createOrganization('131000009', 'Pilloto');
    // `partnerId` is immutable to Mongoose: as the link does, written to the collection.
    await Organization.collection.updateOne({ _id: organizationId }, { $set: { partnerId } });

    expect(await sendAt(59)).toBe(0);

    expect(outbox.messages).toEqual([]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('tell it when the certificate has expired', async () => {
    await sendAt(-2);

    expect(emit).toHaveBeenCalledWith('certificate.expiring', {
      validTo: validTo.toISOString(),
      daysLeft: 0,
      expired: true,
    });
  });
});
