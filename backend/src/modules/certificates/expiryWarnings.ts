import type { Types } from 'mongoose';
import type { EmailMessage, EmailSender } from '../../lib/email';
import { crossedThreshold } from '../../lib/expiryThreshold';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { noticeRecipients } from '../memberships/noticeRecipients';
import { Organization } from '../organizations/organization.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { Certificate } from './certificate.model';

/**
 * E-mail warnings before an Organization's signing certificate expires (implementation plan 10.1;
 * BILLINGSOFT_ARCHITECTURE.md §4.4), earlier than the dashboard's 30-day notice: at 60, 30, 14, 7
 * and 1 days before, and once more when it has expired. Each is sent once per certificate, to the
 * users who may manage it (`billing.certificates.manage`), unless it is a partner's customer
 * (`noticeRecipients`), and to the Organization's webhook (`certificate.expiring`), which is how a
 * partner hears of it. A certificate that expires unnoticed stops the Organization from issuing, so
 * these are the first thing the job does about it.
 */
export const EXPIRY_WARNING_DAYS = [60, 30, 14, 7, 1, 0] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTOR = 'system:certificate-expiry';

/** The smallest threshold `validTo` is within at `at`, or none when it is further off than all. */
export const dueWarning = (validTo: Date, at: Date): number | undefined =>
  crossedThreshold(EXPIRY_WARNING_DAYS, validTo, at);

function warningEmail(
  to: string,
  organization: string,
  validTo: Date,
  threshold: number,
): EmailMessage {
  const date = validTo.toLocaleDateString('es-DO', {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  });
  const expired = threshold === 0;
  return {
    to,
    subject: expired
      ? `El certificado digital de ${organization} está vencido`
      : `El certificado digital de ${organization} vence el ${date}`,
    text: [
      expired
        ? `El certificado digital de ${organization} venció el ${date}: ya no se pueden firmar ni emitir comprobantes.`
        : `El certificado digital de ${organization} vence el ${date}. Cuando venza, no se podrán firmar ni emitir comprobantes.`,
      '',
      'Renueve el certificado con su autoridad certificadora y súbalo en BillingSoft, en la sección Certificado.',
    ].join('\n'),
  };
}

export interface ExpiryWarningsDependencies {
  emailSender: EmailSender;
  events?: WebhookEmitter;
  logger: Logger;
  now: () => Date;
}

export function createExpiryWarnings({
  emailSender,
  events,
  logger,
  now,
}: ExpiryWarningsDependencies) {
  /** Warns about the organization's active certificate if a threshold has been crossed. */
  async function warnOrganization(organizationId: Types.ObjectId): Promise<number> {
    const certificate = await Certificate.findOne({ status: 'active' });
    const organization = await Organization.findOne({ _id: organizationId, isActive: true });
    if (!certificate || !organization) return 0;
    const threshold = dueWarning(certificate.validTo, now());
    if (threshold === undefined) return 0;

    // Claimed first, so that two instances do not both send it.
    const claimed = await Certificate.updateOne(
      {
        _id: certificate._id,
        $or: [{ warnedAtDays: { $exists: false } }, { warnedAtDays: { $gt: threshold } }],
      },
      { $set: { warnedAtDays: threshold } },
    );
    if (claimed.modifiedCount === 0) return 0;

    try {
      await events?.emit('certificate.expiring', {
        validTo: certificate.validTo.toISOString(),
        daysLeft: threshold,
        expired: threshold === 0,
      });
      const to = await noticeRecipients(organization, 'billing.certificates.manage');
      for (const address of to) {
        await emailSender.send(
          warningEmail(address, organization.razonSocial, certificate.validTo, threshold),
        );
      }
      logger.info(
        { organizationId: String(organizationId), threshold, recipients: to.length },
        'Certificate expiry warning sent',
      );
      return to.length;
    } catch (err) {
      // Not sent: allow the next run to try again.
      await Certificate.updateOne(
        { _id: certificate._id },
        certificate.warnedAtDays === undefined || certificate.warnedAtDays === null
          ? { $unset: { warnedAtDays: 1 } }
          : { $set: { warnedAtDays: certificate.warnedAtDays } },
      );
      throw err;
    }
  }

  return {
    /** The job: warns every Organization whose active certificate crossed a threshold. */
    async sendDue(): Promise<number> {
      const within = new Date(now().getTime() + EXPIRY_WARNING_DAYS[0] * DAY_MS);
      const organizationIds = await runAsPlatform(
        { reason: 'find certificates due an expiry warning', actor: ACTOR, logger },
        () =>
          Certificate.distinct('organizationId', { status: 'active', validTo: { $lte: within } }),
      );
      let sent = 0;
      for (const organizationId of organizationIds) {
        try {
          sent += await runWithTenant(organizationId, () => warnOrganization(organizationId));
        } catch (err) {
          logger.error({ err, organizationId: String(organizationId) }, 'Expiry warning failed');
        }
      }
      return sent;
    },
  };
}
