import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import type { Logger } from '../../lib/logger';
import { getBillingSettings } from './settings';

/**
 * Tells whoever the billing settings name (`notifyEmail`) that something needs an operator: a
 * payment's e-CF that failed, a card in trouble, a transfer to confirm. Nobody named: nothing is
 * sent. Never throws: an alert that cannot be sent must not undo what it is about.
 */
export function createOperatorAlert({
  emailSender,
  appOrigin,
  logger,
}: {
  emailSender: EmailSender;
  appOrigin: string;
  logger: Logger;
}) {
  return async function alertOperators(subject: string, paragraphs: string[]): Promise<void> {
    try {
      const { notifyEmail } = await getBillingSettings();
      if (!notifyEmail) return;
      await emailSender.send(
        brandedEmail(
          notifyEmail,
          subject,
          { preheader: subject, heading: subject, paragraphs },
          appOrigin,
        ),
      );
    } catch (err) {
      logger.warn({ err }, 'Could not email a billing alert');
    }
  };
}
