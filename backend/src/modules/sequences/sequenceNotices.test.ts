import type { DgiiEnvironment, EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestOutbox } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { Sequence } from './sequence.model';
import { createSequenceNotices } from './sequenceNotices';
import { createSequences } from './sequences.service';

useTestDatabase();

const logger = pino({ level: 'silent' });
/** A range valid through 2026-12-31 stops at midnight, Dominican time. */
const ENDS_AT = new Date('2027-01-01T04:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

let now: Date;
let outbox: TestOutbox;
const emit = vi.fn(() => Promise.resolve());
const sequences = createSequences({ logger, now: () => now });
let notices: ReturnType<typeof createSequenceNotices>;

beforeEach(() => {
  now = new Date('2026-10-22T12:00:00Z');
  emit.mockClear();
  outbox = new TestOutbox();
  notices = createSequenceNotices({
    sequences,
    emailSender: outbox,
    events: { emit },
    logger,
    now: () => now,
  });
});

/** An Organization with an owner, a user who manages its ranges and one who does not. */
async function organizationWithUsers(
  rnc = '131000001',
  attributes: { ambiente?: DgiiEnvironment; partnerId?: Types.ObjectId } = {},
) {
  const id = await createOrganization(rnc, `Empresa ${rnc}`, { ambiente: 'ecf', ...attributes });
  await addMembership(
    await createUser(`dueno-${rnc}@example.com`),
    id,
    await createRole(id, 'dueno', []),
    { isOrgOwner: true },
  );
  await addMembership(
    await createUser(`contadora-${rnc}@example.com`),
    id,
    await createRole(id, 'contadora', ['billing.sequences.manage']),
  );
  await addMembership(
    await createUser(`lector-${rnc}@example.com`),
    id,
    await createRole(id, 'lector', ['billing.invoices.view']),
  );
  return id;
}

interface Range {
  documentType?: EcfType;
  start?: number;
  end?: number;
  used?: number;
  expiresOn?: string;
}

async function record(
  organizationId: Types.ObjectId,
  { documentType = '31', start = 1, end = 100, used = 0, expiresOn = '2026-12-31' }: Range = {},
) {
  await runWithTenant(organizationId, async () => {
    const range = await sequences.record({
      documentType,
      rangeStart: start,
      rangeEnd: end,
      expiresOn: documentType === '32' || documentType === '34' ? undefined : expiresOn,
    });
    await Sequence.updateOne({ _id: range._id }, { $inc: { next: used } });
  });
}

const runAt = async (daysBeforeExpiry: number) => {
  now = new Date(ENDS_AT.getTime() - daysBeforeExpiry * DAY);
  await notices.sendDue();
};
const subjects = () => outbox.messages.map((message) => message.subject);

describe('sequence notices by e-mail', () => {
  it('say nothing while there are numbers left and the expiry is over 30 days off', async () => {
    await record(await organizationWithUsers());
    await runAt(31);
    expect(outbox.messages).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  it('go to the owner and whoever manages the ranges, but not to other users', async () => {
    await record(await organizationWithUsers());
    await runAt(29);

    expect(outbox.messages.map((message) => message.to).sort()).toEqual([
      'contadora-131000001@example.com',
      'dueno-131000001@example.com',
    ]);
    expect(outbox.messages[0]!.subject).toContain('están por agotarse o vencer');
    expect(outbox.messages[0]!.text).toContain('Tipo 31');
    expect(outbox.messages[0]!.text).toContain('vence el 31 de diciembre de 2026');
  });

  it('come once at 30, 14, 7 and 1 days and once expired, then never again', async () => {
    await record(await organizationWithUsers());
    for (const days of [30, 29, 14, 13, 7, 2, 1, 0.5, -0.01, -1, -60]) await runAt(days);

    // Five notices, each to two users.
    expect(outbox.messages).toHaveLength(10);
    expect(outbox.messages.at(-1)!.subject).toContain('se quedó sin secuencias');
    expect(outbox.messages.at(-1)!.text).toContain('venció el 31 de diciembre de 2026');
  });

  it('come once when numbers run low and once when they run out', async () => {
    const id = await organizationWithUsers();
    await record(id, { used: 90 });
    await notices.sendDue();
    await notices.sendDue();
    expect(outbox.messages).toHaveLength(2);
    expect(outbox.messages[0]!.text).toContain('quedan 10 números');

    await runWithTenant(id, () => Sequence.updateOne({}, { $inc: { next: 10 } }));
    await notices.sendDue();
    await notices.sendDue();
    expect(outbox.messages).toHaveLength(4);
    expect(outbox.messages.at(-1)!.text).toContain('se agotaron los números');

    // Used up already: the date its range would have expired on changes nothing.
    await runAt(7);
    await runAt(-1);
    expect(outbox.messages).toHaveLength(4);
  });

  it('put every type due in a single e-mail: ranges all expire the same day', async () => {
    const id = await organizationWithUsers();
    for (const documentType of ['31', '33', '41'] as const) await record(id, { documentType });
    await record(id, { documentType: '32' });
    await runAt(7);

    expect(outbox.messages).toHaveLength(2);
    const { text } = outbox.messages[0]!;
    for (const type of ['31', '33', '41']) expect(text).toContain(`Tipo ${type}`);
    expect(text).not.toContain('Tipo 32');
  });

  it('do not warn of an expiry a later range already covers, and start afresh with it', async () => {
    const id = await organizationWithUsers();
    await record(id);
    await runAt(30);
    expect(outbox.messages).toHaveLength(2);

    await record(id, { start: 101, end: 200, expiresOn: '2027-12-31' });
    for (const days of [14, 7, 1, -1]) await runAt(days);
    expect(outbox.messages).toHaveLength(2);

    await runAt(-365 + 30);
    expect(outbox.messages).toHaveLength(4);
    expect(outbox.messages.at(-1)!.text).toContain('31 de diciembre de 2027');
  });

  it('are tried again when sending fails, without holding up other Organizations', async () => {
    await record(await organizationWithUsers('131000001'));
    await record(await organizationWithUsers('131000002'));
    outbox.send = (message) =>
      message.to.includes('131000001')
        ? Promise.reject(new Error('mail down'))
        : TestOutbox.prototype.send.call(outbox, message);
    await runAt(7);
    expect(subjects()).toEqual(Array(2).fill(expect.stringContaining('Empresa 131000002')));

    outbox.send = TestOutbox.prototype.send.bind(outbox);
    await notices.sendDue();
    expect(subjects().slice(2)).toEqual(
      Array(2).fill(expect.stringContaining('Empresa 131000001')),
    );
  });

  it('are given once when two instances run at the same time', async () => {
    await record(await organizationWithUsers());
    now = new Date(ENDS_AT.getTime() - 7 * DAY);
    await Promise.all([notices.sendDue(), notices.sendDue()]);
    expect(outbox.messages).toHaveLength(2);
  });

  it.each(['testecf', 'certecf'] as const)(
    'leave out an Organization still in %s',
    async (ambiente) => {
      await record(await organizationWithUsers('131000001', { ambiente }));
      await runAt(-1);
      expect(outbox.messages).toEqual([]);
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('leave out an inactive Organization', async () => {
    const id = await organizationWithUsers();
    await record(id);
    await runAsPlatform({ reason: 'test', actor: 'test', logger }, () =>
      Organization.updateOne({ _id: id }, { isActive: false }),
    );
    await runAt(-1);
    expect(outbox.messages).toEqual([]);
  });
});

describe('sequence notices by webhook', () => {
  it('tell of each expiry threshold once, and of the expiry', async () => {
    await record(await organizationWithUsers());
    for (const days of [30, 29, 1, -1, -2]) await runAt(days);

    const data = { documentType: '31', expiresOn: '2026-12-31' };
    expect(emit.mock.calls).toEqual([
      ['sequence.expiring', { ...data, daysLeft: 30, expired: false }],
      ['sequence.expiring', { ...data, daysLeft: 1, expired: false }],
      ['sequence.expiring', { ...data, daysLeft: 0, expired: true }],
    ]);
  });

  it('leave numbers running out to `sequence.low`, told as they are allocated', async () => {
    await record(await organizationWithUsers(), { used: 100 });
    await notices.sendDue();
    expect(outbox.messages).toHaveLength(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('are all a partner’s customer gets: BillingSoft never e-mails it, even if it has users', async () => {
    const partnerId = await createOrganization('131000009', 'Pilloto');
    const id = await organizationWithUsers('131000001', { partnerId });
    await record(id);
    await runAt(7);
    await runAt(-1);

    expect(outbox.messages).toEqual([]);
    expect(emit).toHaveBeenCalledTimes(2);
  });
});
