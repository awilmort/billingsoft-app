import {
  uploadCertificateRequestSchema,
  type ActiveCertificate,
  type ActiveCertificateResponse,
  type CertificateListResponse,
  type CertificateResponse,
  type CertificateSummary,
  type SigningEventListResponse,
  type SigningEventSummary,
  type UploadCertificateRequest,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import mongoose, { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { validateBody } from '../../middleware/validate';
import { requestActor } from '../../lib/actor';
import { ApiClient } from '../apiClients/apiClient.model';
import { recordAudit } from '../audit/audit';
import { User } from '../users/user.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { Certificate, type CertificateAttributes } from './certificate.model';
import type { CertificateCustody } from './certificateCustody';
import { certificateState } from './certificateState';
import { commonName, fingerprintOf } from './distinguishedName';
import { SigningEvent } from './signingEvent.model';

export const SIGNING_EVENTS_PAGE_SIZE = 25;

type StoredCertificate = CertificateAttributes & { _id: Types.ObjectId };

const USER_PREFIX = 'user:';
const API_CLIENT_PREFIX = 'apiClient:';
const SYSTEM_PREFIX = 'system:';

/** The ids (hex) in `actors` that start with `prefix`. */
const idsWithPrefix = (actors: string[], prefix: string) =>
  [...new Set(actors.filter((actor) => actor.startsWith(prefix)))]
    .map((actor) => actor.slice(prefix.length))
    .filter((id) => Types.ObjectId.isValid(id));

/**
 * The names of the users and API keys among `actors` (`user:<id>`, `apiClient:<id>`), by actor. A
 * user is never deleted, only deactivated; an API key is only revoked.
 */
async function actorNames(actors: string[]): Promise<Map<string, string>> {
  const [users, clients] = await Promise.all([
    User.find({ _id: { $in: idsWithPrefix(actors, USER_PREFIX) } }, { name: 1 }),
    ApiClient.find({ _id: { $in: idsWithPrefix(actors, API_CLIENT_PREFIX) } }, { name: 1 }),
  ]);
  return new Map([
    ...users.map((user) => [`${USER_PREFIX}${String(user._id)}`, user.name] as const),
    ...clients.map((client) => [`${API_CLIENT_PREFIX}${String(client._id)}`, client.name] as const),
  ]);
}

function toSummary(certificate: StoredCertificate, names: Map<string, string>): CertificateSummary {
  return {
    id: String(certificate._id),
    holder: commonName(certificate.subject),
    issuer: commonName(certificate.issuer),
    fingerprint: fingerprintOf(certificate.thumbprintSha256),
    validFrom: certificate.validFrom.toISOString(),
    validTo: certificate.validTo.toISOString(),
    uploadedAt: certificate.createdAt.toISOString(),
    uploadedBy: names.get(certificate.uploadedBy) ?? certificate.uploadedBy,
    supersededAt: certificate.supersededAt?.toISOString(),
  };
}

const toActive = (
  certificate: StoredCertificate,
  names: Map<string, string>,
  at: Date,
): ActiveCertificate => ({
  ...toSummary(certificate, names),
  state: certificateState(certificate, at),
});

/**
 * A stored actor as the signing log shows it: a user by name, an API client by its key's name, a
 * job by its name.
 */
function toActor(actor: string, names: Map<string, string>): SigningEventSummary['actor'] {
  if (actor.startsWith(USER_PREFIX)) {
    return { kind: 'user', name: names.get(actor) ?? actor.slice(USER_PREFIX.length) };
  }
  if (actor.startsWith(API_CLIENT_PREFIX)) {
    return { kind: 'apiClient', name: names.get(actor) ?? actor.slice(API_CLIENT_PREFIX.length) };
  }
  const name = actor.startsWith(SYSTEM_PREFIX) ? actor.slice(SYSTEM_PREFIX.length) : actor;
  return { kind: 'system', name };
}

/**
 * The handlers of the Organization's signing certificate (implementation plan 6.3) — the active
 * one and the ones it replaced, uploading a new one, and the signing log — which every front door
 * to it shares: the dashboard, the embeddable component and `/v1`. The private key never appears in
 * a response, and nothing here reads it (only custody's `sign()` does).
 */
export function certificateHandlers(
  custody: CertificateCustody,
  logger: Logger,
  now: () => Date,
  events: WebhookEmitter,
) {
  return {
    list: (async (_req, res) => {
      const certificates = await Certificate.find().sort({ createdAt: -1, _id: -1 });
      const names = await actorNames(certificates.map((c) => c.uploadedBy));
      const active = certificates.find((certificate) => certificate.status === 'active');
      const body: CertificateListResponse = {
        active: active ? toActive(active, names, now()) : null,
        superseded: certificates
          .filter((certificate) => certificate.status === 'superseded')
          .map((certificate) => toSummary(certificate, names)),
      };
      res.json(body);
    }) satisfies RequestHandler,

    /** Only the certificate in use, for `/v1`. */
    active: (async (_req, res) => {
      const active = await Certificate.findOne({ status: 'active' });
      const names = await actorNames(active ? [active.uploadedBy] : []);
      const body: ActiveCertificateResponse = {
        certificate: active ? toActive(active, names, now()) : null,
      };
      res.json(body);
    }) satisfies RequestHandler,

    upload: [
      validateBody(uploadCertificateRequestSchema),
      (async (req, res) => {
        const { p12, password } = req.body as UploadCertificateRequest;
        const actor = requestActor(req);
        const certificate = await custody.upload({
          p12: Buffer.from(p12, 'base64'),
          password,
          uploadedBy: actor,
        });
        // Uploading or replacing the signing certificate is the Organization's most sensitive change.
        await mongoose.connection.transaction((session) =>
          recordAudit(
            {
              actor,
              action: 'certificate.uploaded',
              details: {
                thumbprintSha256: certificate.thumbprintSha256,
                holder: commonName(certificate.subject),
                validTo: certificate.validTo.toISOString(),
                // The person the software said was using the embeddable component.
                ...(req.embed?.user && { by: req.embed.user }),
              },
            },
            logger,
            session,
          ),
        );
        await events.emit('certificate.uploaded', {
          holder: commonName(certificate.subject),
          validTo: certificate.validTo.toISOString(),
        });
        const names = await actorNames([certificate.uploadedBy]);
        const body: CertificateResponse = { certificate: toActive(certificate, names, now()) };
        res.status(201).json(body);
      }) satisfies RequestHandler,
    ],

    signingEvents: (async (req, res) => {
      const page = pageSchema.parse(req.query.page);
      const { skip, limit } = pageWindow(page, SIGNING_EVENTS_PAGE_SIZE);
      const [events, total] = await Promise.all([
        SigningEvent.find().sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit),
        SigningEvent.countDocuments(),
      ]);
      const names = await actorNames(events.map((event) => event.actor));
      const body: SigningEventListResponse = {
        events: events.map((event) => ({
          id: String(event._id),
          at: event.createdAt.toISOString(),
          documentRef: event.documentRef,
          actor: toActor(event.actor, names),
          outcome: event.outcome,
        })),
        page,
        pageSize: SIGNING_EVENTS_PAGE_SIZE,
        total,
      };
      res.json(body);
    }) satisfies RequestHandler,
  };
}

export type CertificateHandlers = ReturnType<typeof certificateHandlers>;

/**
 * `/api/certificates`, the dashboard's: mounted behind `tenantFromSession` and
 * `billing.certificates.manage`.
 */
export function certificatesRouter(handlers: CertificateHandlers): Router {
  const router = Router();
  router.get('/', handlers.list);
  router.post('/', ...handlers.upload);
  router.get('/signing-events', handlers.signingEvents);
  return router;
}
