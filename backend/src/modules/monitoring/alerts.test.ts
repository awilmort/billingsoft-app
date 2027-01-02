import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestOutbox } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { ALERT_REMINDER_MS, createAlerts, type Alert } from './alerts';
import { OperationalAlertRecord } from './monitoring.model';

useTestDatabase();

const logger = pino({ level: 'silent' });
const OPERATORS = 'operaciones@billingsoft.test';
const HOUR = 60 * 60 * 1000;

let now: Date;
let outbox: TestOutbox;
let alerts: ReturnType<typeof createAlerts>;

beforeEach(() => {
  now = new Date('2026-10-22T12:00:00Z');
  outbox = new TestOutbox();
  alerts = createAlerts({ emailSender: outbox, recipient: OPERATORS, logger, now: () => now });
});

const outage: Alert = {
  key: 'outage:dgii',
  severity: 'warning',
  title: 'La DGII no responde',
  detail: 'Tres chequeos seguidos fallaron.',
};

describe('alerts', () => {
  it('e-mails the operators when a condition appears, and stores it as open', async () => {
    await alerts.reconcile('dgii', [outage]);

    expect(outbox.messages).toEqual([
      expect.objectContaining({
        to: OPERATORS,
        subject: '[BillingSoft aviso] La DGII no responde',
        text: expect.stringContaining('Tres chequeos seguidos fallaron.') as string,
      }),
    ]);
    expect(await OperationalAlertRecord.findOne({ key: outage.key })).toMatchObject({
      source: 'dgii',
      status: 'open',
      severity: 'warning',
      openedAt: now,
    });
  });

  it('marks critical alerts in the subject and the log', async () => {
    const error = vi.spyOn(logger, 'error');
    await alerts.reconcile('api', [{ ...outage, key: 'x', severity: 'critical' }]);

    expect(outbox.messages[0]!.subject).toBe('[BillingSoft CRÍTICO] La DGII no responde');
    expect(error).toHaveBeenCalledWith({ alert: 'x', source: 'api' }, 'La DGII no responde');
  });

  it('does not repeat itself while the condition persists, until the reminder is due', async () => {
    await alerts.reconcile('dgii', [outage]);
    now = new Date(now.getTime() + HOUR);
    await alerts.reconcile('dgii', [outage]);
    expect(outbox.messages).toHaveLength(1);

    now = new Date(now.getTime() + ALERT_REMINDER_MS);
    await alerts.reconcile('dgii', [outage]);
    expect(outbox.messages).toHaveLength(2);
    // The alert kept its start through the reminder.
    expect((await OperationalAlertRecord.findOne({ key: outage.key }))!.openedAt).toEqual(
      new Date('2026-10-22T12:00:00Z'),
    );
  });

  it('tells the operators again when a condition gets worse', async () => {
    await alerts.reconcile('sla', [{ ...outage, key: 'sla', severity: 'warning' }]);
    await alerts.reconcile('sla', [{ ...outage, key: 'sla', severity: 'critical' }]);

    expect(outbox.messages.map((message) => message.subject)).toEqual([
      '[BillingSoft aviso] La DGII no responde',
      '[BillingSoft CRÍTICO] La DGII no responde',
    ]);
  });

  it('refreshes the text of an open alert without e-mailing it again', async () => {
    await alerts.reconcile('dgii', [outage]);
    await alerts.reconcile('dgii', [{ ...outage, detail: 'Seis chequeos seguidos fallaron.' }]);

    expect(outbox.messages).toHaveLength(1);
    expect((await OperationalAlertRecord.findOne({ key: outage.key }))!.detail).toBe(
      'Seis chequeos seguidos fallaron.',
    );
  });

  it('resolves a condition that clears, telling the operators, and only its own source', async () => {
    const other: Alert = { ...outage, key: 'outage:api' };
    await alerts.reconcile('dgii', [outage]);
    await alerts.reconcile('surfaces', [other]);

    now = new Date(now.getTime() + HOUR);
    await alerts.reconcile('dgii', []);

    expect(await OperationalAlertRecord.findOne({ key: outage.key })).toMatchObject({
      status: 'resolved',
      resolvedAt: now,
    });
    expect(await OperationalAlertRecord.findOne({ key: other.key })).toMatchObject({
      status: 'open',
    });
    expect(outbox.messages.at(-1)!.subject).toBe('[BillingSoft resuelto] La DGII no responde');
    expect(outbox.messages).toHaveLength(3);

    // Nothing more is said about what is already resolved.
    await alerts.reconcile('dgii', []);
    expect(outbox.messages).toHaveLength(3);
  });

  it('starts a new occurrence of a resolved alert afresh', async () => {
    await alerts.reconcile('dgii', [outage]);
    await alerts.reconcile('dgii', []);
    now = new Date(now.getTime() + HOUR);
    await alerts.reconcile('dgii', [outage]);

    expect(await OperationalAlertRecord.countDocuments({ key: outage.key })).toBe(1);
    expect(await OperationalAlertRecord.findOne({ key: outage.key })).toMatchObject({
      status: 'open',
      openedAt: now,
    });
    expect((await OperationalAlertRecord.findOne({ key: outage.key }))!.resolvedAt).toBeUndefined();
    expect(outbox.messages.map((message) => message.subject)).toEqual([
      '[BillingSoft aviso] La DGII no responde',
      '[BillingSoft resuelto] La DGII no responde',
      '[BillingSoft aviso] La DGII no responde',
    ]);
  });

  it('keeps the alert and tries the e-mail again on the next run when sending fails', async () => {
    const send = vi.spyOn(outbox, 'send').mockRejectedValueOnce(new Error('Resend is down'));

    await alerts.reconcile('dgii', [outage]);
    expect(await OperationalAlertRecord.findOne({ key: outage.key })).toMatchObject({
      status: 'open',
    });
    expect(outbox.messages).toEqual([]);

    await alerts.reconcile('dgii', [outage]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(outbox.messages).toHaveLength(1);
  });

  it.each(['sequences', 'certificates'] as const)(
    'stores a customer’s own affair (%s) for the console without e-mailing or logging it',
    async (source) => {
      const error = vi.spyOn(logger, 'error').mockClear();
      const own: Alert = { ...outage, key: `${source}:x`, severity: 'critical' };
      await alerts.reconcile(source, [own]);
      now = new Date(now.getTime() + 2 * ALERT_REMINDER_MS);
      await alerts.reconcile(source, [own]);
      expect(await OperationalAlertRecord.findOne({ key: own.key })).toMatchObject({
        status: 'open',
        severity: 'critical',
      });

      await alerts.reconcile(source, []);
      expect(await OperationalAlertRecord.findOne({ key: own.key })).toMatchObject({
        status: 'resolved',
      });
      expect(outbox.messages).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    },
  );

  it('sends one e-mail when two runs open the same alert at once', async () => {
    await Promise.all([alerts.reconcile('dgii', [outage]), alerts.reconcile('dgii', [outage])]);

    expect(outbox.messages).toHaveLength(1);
    expect(await OperationalAlertRecord.countDocuments({ key: outage.key })).toBe(1);
  });
});
