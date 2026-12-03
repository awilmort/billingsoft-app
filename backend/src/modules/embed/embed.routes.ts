import {
  createEmbedSessionRequestSchema,
  exchangeEmbedSessionRequestSchema,
  type EmbedSessionResponse,
  type EmbedTokenResponse,
  type ExchangeEmbedSessionRequest,
  type NewEmbedSession,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import mongoose from 'mongoose';
import { apiClientActor } from '../../lib/actor';
import type { Logger } from '../../lib/logger';
import { validateBody } from '../../middleware/validate';
import { recordAudit } from '../audit/audit';
import type { CertificateHandlers } from '../certificates/certificates.routes';
import { automatedCertificationRouter } from '../certification/certification.routes';
import type { AutomatedCertification } from '../certification/automatedCertification';
import type { Certification } from '../certification/certification.service';
import { requireEmbedComponent, tenantFromEmbedToken } from './embedAuth';
import type { EmbedSessions } from './embedSessions';

/**
 * `POST /v1/certification/sessions`: the handler that lets software's server open the embeddable
 * component for the Organization its key acts for. The session is recorded in that Organization's
 * audit trail, with the person the software said would be using it.
 */
export function embedHandlers(sessions: Pick<EmbedSessions, 'create'>, logger: Logger) {
  return {
    createSession: [
      validateBody(createEmbedSessionRequestSchema),
      (async (req, res) => {
        const request = req.body as NewEmbedSession;
        const body: EmbedSessionResponse = await sessions.create(request, req.apiClient!);
        await mongoose.connection.transaction((session) =>
          recordAudit(
            {
              actor: apiClientActor(req.apiClient!._id),
              action: 'embed.session_created',
              details: {
                components: request.components,
                ...(request.user && { for: request.user }),
              },
            },
            logger,
            session,
          ),
        );
        res.status(201).json(body);
      }) satisfies RequestHandler,
    ],
  };
}

export interface EmbedRouterDependencies {
  sessions: EmbedSessions;
  certificates: CertificateHandlers;
  certification: Certification;
  automated: AutomatedCertification;
}

/**
 * `/api/embed`: what the embeddable component's page calls (BILLINGSOFT_ARCHITECTURE.md §6.5).
 * `/exchange` trades the session's one-time secret for a token; everything else needs that token,
 * and the component the session was created for. Only the automated certification is offered here:
 * the page never asks the person to operate DGII's portal.
 */
export function embedRouter({
  sessions,
  certificates,
  certification,
  automated,
}: EmbedRouterDependencies): Router {
  const router = Router();

  router.post('/exchange', validateBody(exchangeEmbedSessionRequestSchema), async (req, res) => {
    const body: EmbedTokenResponse = await sessions.exchange(
      req.body as ExchangeEmbedSessionRequest,
    );
    res.json(body);
  });

  const frontDoor = tenantFromEmbedToken(sessions);

  const certificate = Router();
  certificate.get('/', certificates.list);
  certificate.post('/', ...certificates.upload);
  router.use('/certificates', frontDoor, requireEmbedComponent('certificate'), certificate);

  router.use(
    '/certification',
    frontDoor,
    requireEmbedComponent('certification'),
    automatedCertificationRouter(certification, automated),
  );

  return router;
}
