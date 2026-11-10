import {
  uploadCertificateRequestSchema,
  type ActiveCertificate,
  type CertificateListResponse,
  type CertificateResponse,
  type CertificateSummary,
  type SigningEventListResponse,
  type SigningEventSummary,
  type UploadCertificateRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { validateBody } from '../../middleware/validate';
import { userActor } from '../../lib/actor';
import { recordAudit } from '../audit/audit';
import { User } from '../users/user.model';
import { Certificate, type CertificateAttributes } from './certificate.model';
import type { CertificateCustody } from './certificateCustody';
import { certificateState } from './certificateState';
import { commonName, fingerprintOf } from './distinguishedName';
import { SigningEvent } from './signingEvent.model';

export const SIGNING_EVENTS_PAGE_SIZE = 25;

type StoredCertificate = CertificateAttributes & { _id: Types.ObjectId };

/** The names of the users `ids` (hex), by id. A user is never deleted, only deactivated. */
async function userNames(ids: string[]): Promise<Map<string, string>> {
  const valid = [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id));
  const users = await User.find({ _id: { $in: valid } }, { name: 1 });
  return new Map(users.map((user) => [String(user._id), user.name]));
}

function toSummary(certificate: StoredCertificate, names: Map<string, string>): CertificateSummary {
  const uploadedBy = String(certificate.uploadedBy);
  return {
    id: String(certificate._id),
    holder: commonName(certificate.subject),
    issuer: commonName(certificate.issuer),
    fingerprint: fingerprintOf(certificate.thumbprintSha256),
    validFrom: certificate.validFrom.toISOString(),
    validTo: certificate.validTo.toISOString(),
    uploadedAt: certificate.createdAt.toISOString(),
    uploadedBy: names.get(uploadedBy) ?? uploadedBy,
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

const USER_PREFIX = 'user:';
const API_CLIENT_PREFIX = 'apiClient:';
const SYSTEM_PREFIX = 'system:';

/**
 * A stored actor (`user:<id>`, `apiClient:<id>`, `system:<job name>`) as the signing log shows it:
 * a user by name, an API client by id, a job by its name.
 */
function toActor(actor: string, names: Map<string, string>): SigningEventSummary['actor'] {
  if (actor.startsWith(USER_PREFIX)) {
    const id = actor.slice(USER_PREFIX.length);
    return { kind: 'user', name: names.get(id) ?? id };
  }
  if (actor.startsWith(API_CLIENT_PREFIX)) {
    return { kind: 'apiClient', name: actor.slice(API_CLIENT_PREFIX.length) };
  }
  const name = actor.startsWith(SYSTEM_PREFIX) ? actor.slice(SYSTEM_PREFIX.length) : actor;
  return { kind: 'system', name };
}

const userIdOf = (actor: string) =>
  actor.startsWith(USER_PREFIX) ? [actor.slice(USER_PREFIX.length)] : [];

/**
 * `/api/certificates`: the Organization's signing certificate (implementation plan 6.3) — the
 * active one and the ones it replaced, uploading a new one, and the signing log. Mounted behind
 * `tenantFromSession` and `billing.certificates.manage`; the private key never appears in a
 * response, and nothing here reads it (only custody's `sign()` does).
 */
export function certificatesRouter(
  custody: CertificateCustody,
  logger: Logger,
  now: () => Date,
): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const certificates = await Certificate.find().sort({ createdAt: -1, _id: -1 });
    const names = await userNames(certificates.map((c) => String(c.uploadedBy)));
    const active = certificates.find((certificate) => certificate.status === 'active');
    const body: CertificateListResponse = {
      active: active ? toActive(active, names, now()) : null,
      superseded: certificates
        .filter((certificate) => certificate.status === 'superseded')
        .map((certificate) => toSummary(certificate, names)),
    };
    res.json(body);
  });

  router.post('/', validateBody(uploadCertificateRequestSchema), async (req, res) => {
    const { p12, password } = req.body as UploadCertificateRequest;
    const certificate = await custody.upload({
      p12: Buffer.from(p12, 'base64'),
      password,
      uploadedBy: req.user!.userId,
    });
    // Uploading or replacing the signing certificate is the Organization's most sensitive change.
    await mongoose.connection.transaction((session) =>
      recordAudit(
        {
          actor: userActor(req.user!.userId),
          action: 'certificate.uploaded',
          details: {
            thumbprintSha256: certificate.thumbprintSha256,
            holder: commonName(certificate.subject),
            validTo: certificate.validTo.toISOString(),
          },
        },
        logger,
        session,
      ),
    );
    const names = await userNames([String(certificate.uploadedBy)]);
    const body: CertificateResponse = { certificate: toActive(certificate, names, now()) };
    res.status(201).json(body);
  });

  router.get('/signing-events', async (req, res) => {
    const page = pageSchema.parse(req.query.page);
    const { skip, limit } = pageWindow(page, SIGNING_EVENTS_PAGE_SIZE);
    const [events, total] = await Promise.all([
      SigningEvent.find().sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit),
      SigningEvent.countDocuments(),
    ]);
    const names = await userNames(events.flatMap((event) => userIdOf(event.actor)));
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
  });

  return router;
}
