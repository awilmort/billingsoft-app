import { contactRequestSchema, type ParsedContactRequest } from '@billingsoft/shared';
import { Router } from 'express';
import type { EmailMessage, EmailSender } from '../../lib/email';
import type { Logger } from '../../lib/logger';
import type { Turnstile } from '../../lib/turnstile';
import { contactRateLimit } from '../../middleware/rateLimit';
import { requireHuman } from '../../middleware/turnstile';
import { validateBody } from '../../middleware/validate';
import { ContactRequest } from './contactRequest.model';

export interface ContactRouterDependencies {
  emailSender: EmailSender;
  logger: Logger;
  turnstile: Turnstile;
  /** BillingSoft's sales inbox. */
  notificationEmail: string;
}

/** The notification BillingSoft receives; replying goes straight to the visitor. */
export function contactNotificationEmail(to: string, request: ParsedContactRequest): EmailMessage {
  return {
    to,
    replyTo: request.email,
    subject: `Solicitud de contacto: ${request.company ?? request.name}`,
    text: [
      `Nombre: ${request.name}`,
      `Correo: ${request.email}`,
      `Empresa: ${request.company ?? '—'}`,
      `Teléfono: ${request.phone ?? '—'}`,
      `Idioma: ${request.locale}`,
      '',
      request.message,
    ].join('\n'),
  };
}

/**
 * `POST /api/contact`: the marketing site's contact form. Stores the request, then notifies
 * BillingSoft in the background — a delivery failure is logged, never lost, since the request is
 * already stored. Rate-limited per client before anything else runs.
 */
export function contactRouter({
  emailSender,
  logger,
  turnstile,
  notificationEmail,
}: ContactRouterDependencies): Router {
  const router = Router();

  router.post(
    '/',
    contactRateLimit(),
    validateBody(contactRequestSchema),
    requireHuman(turnstile, 'contact'),
    async (req, res) => {
      const request = req.body as ParsedContactRequest;
      const stored = await ContactRequest.create(request);
      logger.info({ contactRequestId: String(stored._id) }, 'Contact request received');

      emailSender
        .send(contactNotificationEmail(notificationEmail, request))
        .catch((err: unknown) => {
          logger.error(
            { err, contactRequestId: String(stored._id) },
            'Contact notification delivery failed',
          );
        });
      res.status(204).end();
    },
  );

  return router;
}
