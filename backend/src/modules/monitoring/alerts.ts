import { isCustomerAlertSource, type AlertSeverity, type AlertSource } from '@billingsoft/shared';
import { mongo } from 'mongoose';
import type { EmailSender } from '../../lib/email';
import type { Logger } from '../../lib/logger';
import { OperationalAlertRecord } from './monitoring.model';

/** What a check found wrong. `key` names the condition: the same condition keeps the same key. */
export interface Alert {
  key: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
}

const DUPLICATE_KEY = 11000;

/** An alert still open is e-mailed again this often. */
export const ALERT_REMINDER_MS = 6 * 60 * 60 * 1000;

export interface AlertsDependencies {
  emailSender: EmailSender;
  /** BillingSoft's operators' inbox. */
  recipient: string;
  logger: Logger;
  now: () => Date;
}

/**
 * Turns what each check finds into alerts to BillingSoft's operators (implementation plan 12.1):
 * e-mail and an error-level log line when a condition appears, again when it gets worse or is still
 * there after `ALERT_REMINDER_MS`, and once more when it clears. The alerts are stored, so a
 * restart or a second instance neither repeats them nor forgets them, and the admin console lists
 * them. Those about one customer's own affairs (`isCustomerAlertSource`) are only stored for the
 * console: neither e-mailed nor logged as errors.
 */
export function createAlerts({ emailSender, recipient, logger, now }: AlertsDependencies) {
  async function notify(alert: Alert & { source: AlertSource }): Promise<void> {
    const at = now();
    // Claimed first, so that two instances do not both send it.
    const claimed = await OperationalAlertRecord.updateOne(
      {
        key: alert.key,
        status: 'open',
        $or: [
          { lastNotifiedAt: null },
          { lastNotifiedAt: { $lte: new Date(at.getTime() - ALERT_REMINDER_MS) } },
          { notifiedSeverity: { $ne: alert.severity } },
        ],
      },
      { $set: { lastNotifiedAt: at, notifiedSeverity: alert.severity } },
    );
    if (claimed.modifiedCount === 0) return;

    const level = alert.severity === 'critical' ? 'error' : 'warn';
    logger[level]({ alert: alert.key, source: alert.source }, alert.title);
    try {
      await emailSender.send({
        to: recipient,
        subject: `[BillingSoft ${alert.severity === 'critical' ? 'CRÍTICO' : 'aviso'}] ${alert.title}`,
        text: `${alert.title}\n\n${alert.detail}\n\nVea el estado completo en la consola de administración, sección Monitoreo.`,
      });
    } catch (err) {
      // Not sent: the next run tries again.
      logger.error({ err, alert: alert.key }, 'Alert e-mail failed');
      await OperationalAlertRecord.updateOne(
        { key: alert.key },
        { $unset: { lastNotifiedAt: 1, notifiedSeverity: 1 } },
      );
    }
  }

  async function open(source: AlertSource, alert: Alert): Promise<void> {
    const at = now();
    const fields = { source, severity: alert.severity, title: alert.title, detail: alert.detail };
    // A new occurrence of a resolved alert starts afresh; an open one keeps its start.
    const reopened = await OperationalAlertRecord.updateOne(
      { key: alert.key, status: 'resolved' },
      {
        $set: { ...fields, status: 'open', openedAt: at },
        $unset: { resolvedAt: 1, lastNotifiedAt: 1, notifiedSeverity: 1 },
      },
    );
    if (reopened.matchedCount === 0) {
      const refreshed = await OperationalAlertRecord.updateOne(
        { key: alert.key, status: 'open' },
        { $set: fields },
      );
      if (refreshed.matchedCount === 0) {
        try {
          await OperationalAlertRecord.create({ key: alert.key, ...fields, openedAt: at });
        } catch (err) {
          // Another instance opened it first: it will notify.
          if (!(err instanceof mongo.MongoServerError && err.code === DUPLICATE_KEY)) throw err;
        }
      }
    }
    if (!isCustomerAlertSource(source)) await notify({ ...alert, source });
  }

  async function resolve(key: string): Promise<void> {
    const alert = await OperationalAlertRecord.findOneAndUpdate(
      { key, status: 'open' },
      { $set: { status: 'resolved', resolvedAt: now() } },
    );
    if (!alert || isCustomerAlertSource(alert.source)) return;
    logger.info({ alert: key, source: alert.source }, `Resolved: ${alert.title}`);
    try {
      await emailSender.send({
        to: recipient,
        subject: `[BillingSoft resuelto] ${alert.title}`,
        text: `Ya no se detecta: ${alert.title}\n\nAbierta desde ${alert.openedAt.toISOString()}.`,
      });
    } catch (err) {
      logger.error({ err, alert: key }, 'Alert resolution e-mail failed');
    }
  }

  return {
    /**
     * Records the result of checking `source` as a whole: `active` are the conditions found now.
     * Opens the new ones, reminds the operators of those that persist, resolves the ones that cleared.
     */
    async reconcile(source: AlertSource, active: Alert[]): Promise<void> {
      const keys = active.map((alert) => alert.key);
      const cleared = await OperationalAlertRecord.find({
        source,
        status: 'open',
        key: { $nin: keys },
      });
      for (const alert of cleared) await resolve(alert.key);
      for (const alert of active) await open(source, alert);
    },
  };
}

export type Alerts = ReturnType<typeof createAlerts>;
