import type { Types } from 'mongoose';
import type { EmailMessage, EmailSender } from '../../lib/email';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { resolvePermissions } from '../roles/permissions';
import { User } from '../users/user.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { Certificate } from './certificate.model';

/**
 * E-mail warnings before an Organization's signing certificate expires (implementation plan 10.1;
 * BILLINGSOFT_ARCHITECTURE.md §4.4), earlier than the dashboard's 30-day notice: at 60, 30, 14, 7
 * and 1 days before, and once more when it has expired. Each is sent once per certificate, to the
 * users who may manage it (`billing.certificates.manage`) and to the Organization's webhook
 * (`certificate.expiring`), which is how a partner whose customers have no users hears of it. A
 * certificate that expires unnoticed stops the Organization from issuing, so these are the first
 * thing the job does about it.
 */
export const EXPIRY_WARNING_DAYS = [60, 30, 14, 7, 1, 0] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTOR = 'system:certificate-expiry';

/** The smallest threshold `validTo` is within at `at`, or none when it is further off than all. */
export function dueWarning(validTo: Date, at: Date): number | undefined {
  const daysLeft = (validTo.getTime() - at.getTime()) / DAY_MS;
  return daysLeft < 0 ? 0 : EXPIRY_WARNING_DAYS.findLast((days) => daysLeft <= days);
}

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
  /** The e-mail addresses of the current tenant's active users who may manage the certificate. */
  async function recipients(organizationId: Types.ObjectId): Promise<string[]> {
    const memberships = await OrganizationMembership.find({ organizationId, isActive: true });
    const users = await User.find({
      _id: { $in: memberships.map((membership) => membership.userId) },
      isActive: true,
    });
    const emails = new Map(users.map((user) => [String(user._id), user.email]));
    const managers = [];
    for (const membership of memberships) {
      const permissions = await resolvePermissions(membership);
      const email = emails.get(String(membership.userId));
      if (email && permissions.includes('billing.certificates.manage')) managers.push(email);
    }
    return managers;
  }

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
      const to = await recipients(organizationId);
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
