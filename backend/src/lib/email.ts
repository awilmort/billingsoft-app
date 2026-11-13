import type { Env } from '../config/env';
import type { Logger } from './logger';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** The styled version; clients that cannot show it fall back to `text`. */
  html?: string;
  /** Where replies go, when not to the sender (e.g. the visitor who filled in the contact form). */
  replyTo?: string;
  /** Files sent with it: a receipt's PDF and XML. */
  attachments?: { filename: string; content: Buffer }[];
}

/** Sends transactional email. Injected into the app so tests capture messages instead. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

const RESEND_API_URL = 'https://api.resend.com/emails';

/** Sends through Resend's HTTP API. */
export function resendEmailSender(
  apiKey: string,
  from: string,
  fetchFn: typeof fetch = fetch,
): EmailSender {
  return {
    async send({ to, subject, text, html, replyTo, attachments }) {
      const res = await fetchFn(RESEND_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          text,
          ...(html && { html }),
          ...(replyTo && { reply_to: replyTo }),
          ...(attachments?.length && {
            attachments: attachments.map(({ filename, content }) => ({
              filename,
              content: content.toString('base64'),
            })),
          }),
        }),
      });
      if (!res.ok) throw new Error(`Resend refused the email with status ${res.status}`);
    },
  };
}

/**
 * Development only (production refuses it, config/env.ts): writes each email, links included, to
 * the log, so flows can be followed locally without a provider account.
 */
export function logEmailSender(logger: Logger): EmailSender {
  return {
    send({ attachments, ...message }) {
      logger.info(
        {
          email: message,
          ...(attachments?.length && { attachments: attachments.map((file) => file.filename) }),
        },
        'Email not sent (EMAIL_TRANSPORT=log)',
      );
      return Promise.resolve();
    },
  };
}

export function createEmailSender(
  env: Pick<Env, 'EMAIL_TRANSPORT' | 'EMAIL_FROM' | 'RESEND_API_KEY'>,
  logger: Logger,
): EmailSender {
  if (env.EMAIL_TRANSPORT === 'resend') {
    // Presence is guaranteed by loadEnv when the transport is resend.
    return resendEmailSender(env.RESEND_API_KEY!, env.EMAIL_FROM!);
  }
  return logEmailSender(logger);
}
