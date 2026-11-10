import type { ApprovalDecision, DeliveryTarget } from '@billingsoft/shared';
import mongoose, { Types, type HydratedDocument } from 'mongoose';
import { principalActor, type Principal } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import {
  currentOrganizationId,
  findOrganizationsWithWork,
  runWithTenant,
} from '../../tenancy/tenantContext';
import type { CertificateCustody } from '../certificates/certificateCustody';
import type { DgiiEnvironment } from '@billingsoft/shared';
import type { DgiiClient } from '../dgii/dgiiClient';
import { DgiiRequestError } from '../dgii/http';
import { signXml, type DigestSigner } from '../dgii/xmlSignature';
import type { Directory } from '../directory/directory.service';
import { Organization } from '../organizations/organization.model';
import { buildAcecf } from './acecf';
import { ApprovalDelivery, type ApprovalDeliveryAttributes } from './approvalDelivery.model';
import { PeerRequestError, type PeerClient } from './peerClient';
import { ReceivedDocument, type ReceivedDocumentAttributes } from './receivedDocument.model';

/**
 * Commercial approval of received documents (implementation plan 7.2; DGII's "Formato Aprobación
 * Comercial" and "Informe Técnico e-CF" §8): the Organization, as buyer, approves or rejects a
 * document another issuer sent it — once — with an ACECF signed with its certificate, which goes to
 * the issuer's approval service and, as DGII requires, a copy to DGII. Each recipient is a
 * delivery, tried at once and then again with growing delays (1 minute, doubling to 1 hour) for
 * up to 72 hours, until it is delivered or the recipient refuses it.
 */

export const FIRST_RETRY_DELAY_MS = 60_000;
export const MAX_RETRY_DELAY_MS = 60 * 60_000;
/** After this long undelivered, a delivery has `failed`, for a person to retry. */
export const DELIVERY_GIVE_UP_MS = 72 * 60 * 60_000;
/** A claimed delivery is not claimed again for this long: longer than one attempt can take. */
const CLAIM_LEASE_MS = 2 * 60_000;

/** Who the delivery job acts as. */
const DELIVERY_ACTOR = 'system:approval-delivery';

/** DGII's answer to an approval it could not process yet, which it asks to send again. */
const DGII_TRY_AGAIN = /intentar nuevamente/i;

/** How long to wait after `attempts` failed attempts: 1 min, 2 min, 4 min… 1 hour. */
export function retryDelay(attempts: number): number {
  return Math.min(FIRST_RETRY_DELAY_MS * 2 ** (attempts - 1), MAX_RETRY_DELAY_MS);
}

type DeliveryDocument = HydratedDocument<ApprovalDeliveryAttributes>;
type ReceivedDocumentDocument = HydratedDocument<ReceivedDocumentAttributes>;

/** How one attempt ended. */
type AttemptOutcome =
  | { kind: 'delivered'; messages: string[] }
  | { kind: 'refused'; messages: string[] }
  | { kind: 'retry'; messages: string[] };

/** The ACECF's file name: the buyer's RNC and the e-NCF (DGII's naming standard). */
const acecfFileName = (buyerRnc: string, encf: string) => `${buyerRnc}${encf}.xml`;

/** What a recipient that answered with an error said, or null when it did not answer at all. */
function recipientAnswer(err: unknown): { status: number; message: string } | null {
  if (err instanceof DgiiRequestError) return { status: err.status, message: err.dgiiMessage };
  if (err instanceof PeerRequestError) return { status: err.status, message: err.peerMessage };
  return null;
}

/**
 * Whether a recipient's answer is a final no: a 4xx other than an authentication, timeout or
 * rate-limit one. Anything else — unreachable, 5xx — is tried again.
 */
const isFinalRefusal = (status: number) =>
  status >= 400 && status < 500 && ![401, 408, 429].includes(status);

export interface ApprovalsDependencies {
  custody: CertificateCustody;
  /** DGII's services of an environment: approvals go to the one the Organization is in. */
  clients: (environment: DgiiEnvironment) => Pick<DgiiClient, 'submitApproval'>;
  directory: Pick<Directory, 'lookup'>;
  peers: PeerClient;
  logger: Logger;
  now: () => Date;
}

export interface DecideRequest {
  receivedDocumentId: Types.ObjectId;
  decision: ApprovalDecision;
  reason?: string;
  /** Who decides: a user of the dashboard, or an API key. */
  decidedBy: Principal;
}

export function createApprovals({
  custody,
  clients,
  directory,
  peers,
  logger,
  now,
}: ApprovalsDependencies) {
  const signerFor =
    (documentRef: string, actor: string): DigestSigner =>
    (digest) =>
      custody.sign({
        organizationId: currentOrganizationId('Signing'),
        digest,
        documentRef,
        actor,
      });

  /** The current tenant's received document `id`; 404 for a malformed id as for an unknown one. */
  async function findReceived(id: Types.ObjectId | string): Promise<ReceivedDocumentDocument> {
    const document = Types.ObjectId.isValid(id) ? await ReceivedDocument.findById(id) : null;
    if (!document) throw new AppError(404, 'NOT_FOUND', 'Documento recibido no encontrado.');
    return document;
  }

  /** One attempt at `delivery`, saying how it ended; never throws for the recipient's sake. */
  async function attempt(
    delivery: DeliveryDocument,
    received: ReceivedDocumentDocument,
  ): Promise<AttemptOutcome> {
    const { xml } = received.approval!;
    const organization = await Organization.findById(currentOrganizationId('Delivery'), {
      rnc: 1,
      ambiente: 1,
    });
    const fileName = acecfFileName(organization!.rnc, received.encf);
    try {
      if (delivery.target === 'dgii') {
        const answer = await clients(organization!.ambiente).submitApproval(fileName, xml);
        if (answer.accepted) return { kind: 'delivered', messages: answer.messages };
        const tryAgain = answer.messages.some((message) => DGII_TRY_AGAIN.test(message));
        return { kind: tryAgain ? 'retry' : 'refused', messages: answer.messages };
      }
      const services = await directory.lookup(received.issuerRnc);
      if (!services?.approvalUrl) {
        return {
          kind: 'retry',
          messages: [
            'El emisor no tiene un servicio de aprobación comercial en el directorio de la DGII.',
          ],
        };
      }
      await peers.sendApproval(
        { approvalUrl: services.approvalUrl, authenticationUrl: services.authenticationUrl },
        { fileName, xml },
        signerFor(`semilla ${received.issuerRnc}`, DELIVERY_ACTOR),
      );
      return { kind: 'delivered', messages: [] };
    } catch (err) {
      const answer = recipientAnswer(err);
      if (answer && isFinalRefusal(answer.status)) {
        return { kind: 'refused', messages: [answer.message] };
      }
      logger.warn(
        { err, receivedDocumentId: String(received._id), target: delivery.target },
        'Could not deliver a commercial approval; trying again later',
      );
      return {
        kind: 'retry',
        messages: [answer?.message ?? 'No se pudo conectar con el destinatario.'],
      };
    }
  }

  /** Attempts `delivery` and records where it stands afterwards. */
  async function deliver(delivery: DeliveryDocument): Promise<void> {
    const received = await findReceived(delivery.receivedDocumentId);
    const outcome = await attempt(delivery, received);
    const at = now();
    const attempts = delivery.attempts + 1;
    const gaveUp =
      outcome.kind === 'retry' &&
      at.getTime() - delivery.pendingSince.getTime() >= DELIVERY_GIVE_UP_MS;
    const status = {
      delivered: 'delivered',
      refused: 'refused',
      retry: gaveUp ? 'failed' : 'pending',
    }[outcome.kind];
    await ApprovalDelivery.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status,
          attempts,
          lastAttemptAt: at,
          messages: outcome.messages,
          ...(outcome.kind === 'delivered' && { deliveredAt: at }),
          ...(status === 'pending' && {
            nextAttemptAt: new Date(at.getTime() + retryDelay(attempts)),
          }),
        },
        ...(status !== 'pending' && { $unset: { nextAttemptAt: 1 } }),
      },
    );
    logger.info(
      {
        audit: 'approval_delivery',
        organizationId: String(delivery.organizationId),
        receivedDocumentId: String(received._id),
        target: delivery.target,
        status,
      },
      'Commercial approval delivery attempted',
    );
  }

  /**
   * Claims the current tenant's next delivery due an attempt, pushing its next attempt out by the
   * lease in the same atomic update, so a second job (another instance) cannot claim it meanwhile.
   */
  const claim = () =>
    ApprovalDelivery.findOneAndUpdate(
      { status: 'pending', nextAttemptAt: { $lte: now() } },
      { $set: { nextAttemptAt: new Date(now().getTime() + CLAIM_LEASE_MS) } },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    );

  /** Attempts every delivery of `documentId` that is due, at once (right after a decision). */
  async function deliverNow(documentId: Types.ObjectId): Promise<void> {
    const due = await ApprovalDelivery.find({ receivedDocumentId: documentId, status: 'pending' });
    for (const delivery of due) await deliver(delivery);
  }

  /**
   * Approves or rejects one of the current tenant's received documents: signs its ACECF and records
   * the decision and both deliveries together, once — a document already decided answers 409 —
   * then attempts both deliveries. Answers the document as it then stands.
   */
  async function decide({ receivedDocumentId, decision, reason, decidedBy }: DecideRequest) {
    const received = await findReceived(receivedDocumentId);
    if (received.approval) throw alreadyDecided();
    const organization = await Organization.findById(currentOrganizationId('Decision'), { rnc: 1 });
    const at = now();
    const xml = await signXml(
      buildAcecf({
        issuerRnc: received.issuerRnc,
        encf: received.encf,
        issuedOn: received.issuedOn,
        total: received.total.toString(),
        buyerRnc: organization!.rnc,
        decision,
        reason,
        at,
      }),
      signerFor(`ACECF ${received.issuerRnc} ${received.encf}`, principalActor(decidedBy)),
    );

    const decided = await mongoose.connection.transaction(async (session) => {
      const { modifiedCount } = await ReceivedDocument.updateOne(
        { _id: received._id, approval: { $exists: false } },
        {
          $set: {
            approval: {
              decision,
              reason,
              decidedAt: at,
              ...('apiClientId' in decidedBy
                ? { apiClientId: decidedBy.apiClientId }
                : { decidedBy: decidedBy.userId }),
              xml,
            },
          },
        },
        { session },
      );
      if (modifiedCount === 0) return false;
      for (const target of ['dgii', 'issuer'] satisfies DeliveryTarget[]) {
        await ApprovalDelivery.create(
          [
            {
              receivedDocumentId: received._id,
              target,
              pendingSince: at,
              nextAttemptAt: at,
              retainUntil: received.retainUntil,
            },
          ],
          { session },
        );
      }
      return true;
    });
    // Another decision was recorded between the check above and this one.
    if (!decided) throw alreadyDecided();
    logger.info(
      {
        audit: 'commercial_approval_decided',
        organizationId: String(organization!._id),
        receivedDocumentId: String(received._id),
        actor: principalActor(decidedBy),
        decision,
      },
      'Commercial approval decided',
    );
    await deliverNow(received._id);
  }

  /**
   * Tries a `failed` delivery of one of the current tenant's received documents again: at once,
   * then for another 72 hours at the longest delay (its attempts keep counting); 409 for a delivery
   * that has not failed.
   */
  async function retry(receivedDocumentId: Types.ObjectId | string, target: DeliveryTarget) {
    const received = await findReceived(receivedDocumentId);
    const at = now();
    const delivery = await ApprovalDelivery.findOneAndUpdate(
      { receivedDocumentId: received._id, target, status: 'failed' },
      // A fresh 72 hours, counted from now.
      { $set: { status: 'pending', pendingSince: at, nextAttemptAt: at } },
      { returnDocument: 'after' },
    );
    if (!delivery) {
      throw new AppError(409, 'CONFLICT', 'Solo se puede reintentar un envío que falló.');
    }
    await deliver(delivery);
  }

  /** Every due delivery of the current tenant, one at a time; stops at an unexpected error. */
  async function deliverOrganization(): Promise<number> {
    let delivered = 0;
    for (let delivery = await claim(); delivery; delivery = await claim()) {
      delivered += 1;
      try {
        await deliver(delivery);
      } catch (err) {
        logger.error(
          {
            err,
            organizationId: String(delivery.organizationId),
            deliveryId: String(delivery._id),
          },
          'Commercial approval delivery failed unexpectedly',
        );
        break;
      }
    }
    return delivered;
  }

  /**
   * The delivery job: finds the Organizations with due deliveries in platform mode, then delivers
   * each one's in its own tenant context, with its own certificate and DGII session. Returns how
   * many deliveries were attempted.
   */
  async function deliverDue(): Promise<number> {
    const organizationIds = await findOrganizationsWithWork(
      { reason: 'find commercial approvals due delivery', actor: DELIVERY_ACTOR, logger },
      () =>
        ApprovalDelivery.distinct('organizationId', {
          status: 'pending',
          nextAttemptAt: { $lte: now() },
        }),
    );
    let attempted = 0;
    for (const organizationId of organizationIds) {
      attempted += await runWithTenant(organizationId, deliverOrganization);
    }
    return attempted;
  }

  return { decide, retry, deliverDue, findReceived };
}

const alreadyDecided = () =>
  new AppError(409, 'CONFLICT', 'Este documento ya fue aprobado o rechazado.');

export type Approvals = ReturnType<typeof createApprovals>;
