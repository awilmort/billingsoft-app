import {
  NOTIFIED_MAX_DAYS,
  REGULARIZATION_DAYS,
  TRANSMISSION_HOURS,
  type Contingency,
  type ContingencyDeadline,
  type PlatformContingency,
  type StartContingencyRequest,
} from '@billingsoft/shared';
import mongoose, { mongo, Types, type HydratedDocument } from 'mongoose';
import { dominicanDate } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import {
  currentOrganizationId,
  findOrganizationsWithWork,
  runAsPlatform,
  runWithTenant,
} from '../../tenancy/tenantContext';
import { userActor } from '../../lib/actor';
import { recordAudit } from '../audit/audit';
import type { AuditAction } from '../audit/auditEvent.model';
import { DgiiRequestError } from '../dgii/http';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import type { Transmission } from '../transmission/transmission.service';
import { ContingencyPeriod, type ContingencyAttributes } from './contingency.model';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Who the retry job acts as. */
const RETRY_ACTOR = 'system:contingency';

type Period = HydratedDocument<ContingencyAttributes>;

/** `date` (`YYYY-MM-DD`) moved by `days` calendar days. */
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The last instant of the Dominican calendar day `date`. */
const endOfDay = (date: string) => new Date(`${date}T23:59:59.999-04:00`);

/**
 * The clock a period is running against (BILLINGSOFT_ARCHITECTURE.md §3.7), or none:
 * - notified, ongoing: it may last 15 calendar days, the first included;
 * - notified, ended: it must be regularized within 30 calendar days of ending;
 * - offline signing, restored: what it issued must be sent within 72 hours of DGII being reachable
 *   again (none while DGII is still unreachable, nor once everything has been sent).
 */
export function contingencyDeadline(
  period: Pick<ContingencyAttributes, 'kind' | 'status' | 'startedAt' | 'endedAt'>,
  pendingDocuments: number,
  at: Date,
): ContingencyDeadline | undefined {
  let deadline: { kind: ContingencyDeadline['kind']; at: Date } | undefined;
  if (period.kind === 'notified' && period.status === 'active') {
    deadline = {
      kind: 'end',
      at: endOfDay(addDays(dominicanDate(period.startedAt), NOTIFIED_MAX_DAYS - 1)),
    };
  } else if (period.kind === 'notified' && period.status === 'ended') {
    deadline = {
      kind: 'regularize',
      at: endOfDay(addDays(dominicanDate(period.endedAt!), REGULARIZATION_DAYS)),
    };
  } else if (
    period.kind === 'offline_signing' &&
    period.status === 'ended' &&
    pendingDocuments > 0
  ) {
    deadline = {
      kind: 'transmit',
      at: new Date(period.endedAt!.getTime() + TRANSMISSION_HOURS * HOUR_MS),
    };
  }
  return deadline && { ...deadline, at: deadline.at.toISOString(), overdue: at > deadline.at };
}

export interface ContingenciesDependencies {
  transmission: Pick<Transmission, 'submit'>;
  logger: Logger;
  now: () => Date;
  /** Tells the Organization's webhook when a contingency starts and when it is regularized. */
  events?: WebhookEmitter;
}

/**
 * Contingency mode (implementation plan 9.1; BILLINGSOFT_ARCHITECTURE.md §3.7). Offline signing:
 * when a document cannot be sent because DGII is unreachable, it is flagged as issued in the
 * Organization's ongoing offline period (opened on the first one), and `retryDue` sends such
 * documents until DGII answers, which ends the period and starts its 72-hour clock; it closes once
 * all have been sent. Notified contingency: declared by the Organization (DGII's notification is
 * theirs to make), ended and regularized by it, against the 15- and 30-day clocks.
 */
export function createContingencies({
  transmission,
  logger,
  now,
  events,
}: ContingenciesDependencies) {
  const pendingIn = (period: { _id: Types.ObjectId }) =>
    EcfDocument.countDocuments({ contingencyId: period._id, status: 'signed' });

  async function toBody(period: Period): Promise<Contingency> {
    const pending = period.kind === 'offline_signing' ? await pendingIn(period) : undefined;
    return {
      id: String(period._id),
      kind: period.kind,
      status: period.status,
      startedAt: period.startedAt.toISOString(),
      endedAt: period.endedAt?.toISOString(),
      closedAt: period.closedAt?.toISOString(),
      reason: period.reason ?? undefined,
      dgiiReference: period.dgiiReference ?? undefined,
      pendingDocuments: pending,
      deadline: contingencyDeadline(period, pending ?? 0, now()),
    };
  }

  /** The current tenant's period `id`; 404 for a malformed id exactly as for an unknown one. */
  async function find(id: string): Promise<Period> {
    const period = Types.ObjectId.isValid(id) ? await ContingencyPeriod.findById(id) : null;
    if (!period) throw new AppError(404, 'NOT_FOUND', 'Contingencia no encontrada.');
    return period;
  }

  /** Runs `change` and its audit record as one transaction. */
  function audited(
    userId: Types.ObjectId,
    action: AuditAction,
    period: Period,
    details: Record<string, unknown>,
    change: () => void,
  ) {
    return mongoose.connection.transaction(async (session) => {
      change();
      await period.save({ session });
      await recordAudit(
        { actor: userActor(userId), action, details: { id: String(period._id), ...details } },
        logger,
        session,
      );
    });
  }

  /**
   * Flags a signed document of the current tenant as issued in contingency, because DGII could not
   * be reached: in the ongoing offline period, opened if there is none. A document already flagged
   * keeps its period.
   */
  async function markOffline(documentId: Types.ObjectId): Promise<void> {
    const organizationId = currentOrganizationId('Opening a contingency');
    const filter = { kind: 'offline_signing' as const, status: 'active' as const };
    const open = () =>
      ContingencyPeriod.findOneAndUpdate(
        filter,
        { $setOnInsert: { startedAt: now() } },
        { upsert: true, returnDocument: 'after' },
      );
    const wasOngoing = !!(await ContingencyPeriod.exists(filter));
    let period;
    try {
      period = await open();
    } catch (err) {
      // Two documents opening it at once: the other one won.
      if (!(err instanceof mongo.MongoServerError && err.code === 11000)) throw err;
      period = await open();
    }
    if (!wasOngoing) {
      await events?.emit('contingency.entered', {
        contingencyId: String(period._id),
        kind: 'offline_signing',
        startedAt: period.startedAt.toISOString(),
      });
    }
    const flagged = await EcfDocument.updateOne(
      { _id: documentId, status: 'signed', contingencyId: { $exists: false } },
      { $set: { contingencyId: period._id } },
    );
    if (flagged.modifiedCount > 0) {
      logger.warn(
        { organizationId: String(organizationId), documentId, contingencyId: String(period._id) },
        'Document issued in contingency: DGII is unreachable',
      );
    }
  }

  /** Sends the signed documents of the current tenant's offline periods; closes finished ones. */
  async function retryOrganization(): Promise<void> {
    const periods = await ContingencyPeriod.find({
      kind: 'offline_signing',
      status: { $in: ['active', 'ended'] },
    }).sort({ startedAt: 1 });

    for (const period of periods) {
      // An ended period is retried until its 72 hours are up; after that a person must look.
      const deadline = contingencyDeadline(period, 1, now());
      if (period.status === 'ended' && deadline?.overdue) continue;

      const documents = await EcfDocument.find(
        { contingencyId: period._id, status: 'signed' },
        { _id: 1 },
      ).sort({ createdAt: 1 });
      for (const documentId of documents.map((document) => document._id as Types.ObjectId)) {
        try {
          await transmission.submit({ documentId, actor: RETRY_ACTOR });
        } catch (err) {
          // A refusal is DGII answering: it is reachable, and the document needs a person.
          if (!(err instanceof DgiiRequestError)) {
            logger.info(
              { organizationId: String(period.organizationId) },
              'DGII still unreachable',
            );
            break;
          }
          logger.error({ err, documentId }, 'DGII refused a contingency document');
        }
        if (period.status === 'active') {
          period.status = 'ended';
          period.endedAt = now();
          await period.save();
          logger.info(
            { organizationId: String(period.organizationId), contingencyId: String(period._id) },
            'DGII reachable again: contingency documents are being sent',
          );
        }
      }
      // Everything was sent by hand meanwhile: DGII was reachable.
      if (period.status === 'active' && documents.length === 0) {
        period.status = 'ended';
        period.endedAt = now();
      }
      if (period.status === 'ended' && (await pendingIn(period)) === 0) {
        period.status = 'closed';
        period.closedAt = now();
        await period.save();
        await events?.emit('contingency.regularized', {
          contingencyId: String(period._id),
          kind: 'offline_signing',
        });
      }
    }
  }

  return {
    markOffline,

    /** The retry job: finds the Organizations with open offline periods, and retries each in turn. */
    async retryDue(): Promise<void> {
      const organizationIds = await findOrganizationsWithWork(
        { reason: 'find contingency documents to send', actor: RETRY_ACTOR, logger },
        () =>
          ContingencyPeriod.distinct('organizationId', {
            kind: 'offline_signing',
            status: { $in: ['active', 'ended'] },
          }),
      );
      for (const organizationId of organizationIds) {
        await runWithTenant(organizationId, retryOrganization);
      }
    },

    async list(): Promise<Contingency[]> {
      const periods = await ContingencyPeriod.find().sort({ startedAt: -1, _id: -1 });
      return Promise.all(periods.map(toBody));
    },

    /** Every Organization's contingencies not yet closed, the most urgent first (platform console). */
    async listOpen(operatorId: Types.ObjectId): Promise<PlatformContingency[]> {
      return runAsPlatform(
        { reason: 'list contingencies', actor: `platform:${String(operatorId)}`, logger },
        async () => {
          const periods = await ContingencyPeriod.find({ status: { $ne: 'closed' } });
          const organizations = new Map(
            (await Organization.find({ _id: { $in: periods.map((p) => p.organizationId) } })).map(
              (organization) => [String(organization._id), organization],
            ),
          );
          const bodies = await Promise.all(
            periods.map(async (period) => {
              const organization = organizations.get(String(period.organizationId))!;
              return {
                ...(await toBody(period)),
                organizationId: String(period.organizationId),
                razonSocial: organization.razonSocial,
                rnc: organization.rnc,
              };
            }),
          );
          const urgency = (body: PlatformContingency) =>
            body.deadline ? Date.parse(body.deadline.at) : Infinity;
          return bodies.sort((a, b) => urgency(a) - urgency(b));
        },
      );
    },

    /** Records a contingency the Organization notified to DGII. One ongoing at a time. */
    async start(request: StartContingencyRequest, userId: Types.ObjectId): Promise<Contingency> {
      if (request.startedOn > dominicanDate(now())) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
          startedOn: 'La contingencia no puede empezar en el futuro.',
        });
      }
      const period = new ContingencyPeriod({
        kind: 'notified',
        startedAt: new Date(`${request.startedOn}T00:00:00-04:00`),
        reason: request.reason,
        dgiiReference: request.dgiiReference,
      });
      try {
        await audited(userId, 'contingency.started', period, { ...request }, () => undefined);
      } catch (err) {
        if (err instanceof mongo.MongoServerError && err.code === 11000) {
          throw new AppError(
            409,
            'CONFLICT',
            'Ya hay una contingencia notificada en curso: termínela primero.',
          );
        }
        throw err;
      }
      await events?.emit('contingency.entered', {
        contingencyId: String(period._id),
        kind: 'notified',
        startedAt: period.startedAt.toISOString(),
      });
      return toBody(period);
    },

    /** Ends an ongoing notified contingency: paper documents stop, the 30 days begin. */
    async end(id: string, userId: Types.ObjectId): Promise<Contingency> {
      const period = await find(id);
      if (period.kind !== 'notified' || period.status !== 'active') {
        throw new AppError(409, 'CONFLICT', 'Esta contingencia no está en curso.');
      }
      await audited(userId, 'contingency.ended', period, {}, () => {
        period.status = 'ended';
        period.endedAt = now();
      });
      return toBody(period);
    },

    /** Closes an ended notified contingency: its paper documents have been regularized. */
    async regularize(id: string, userId: Types.ObjectId): Promise<Contingency> {
      const period = await find(id);
      if (period.kind !== 'notified' || period.status !== 'ended') {
        throw new AppError(409, 'CONFLICT', 'Primero termine la contingencia.');
      }
      await audited(userId, 'contingency.regularized', period, {}, () => {
        period.status = 'closed';
        period.closedAt = now();
      });
      await events?.emit('contingency.regularized', {
        contingencyId: String(period._id),
        kind: 'notified',
      });
      return toBody(period);
    },

    /** The current tenant's not-yet-closed periods (the dashboard). */
    async listOpenOfTenant(): Promise<Contingency[]> {
      const periods = await ContingencyPeriod.find({ status: { $ne: 'closed' } }).sort({
        startedAt: 1,
      });
      return Promise.all(periods.map(toBody));
    },
  };
}

export type Contingencies = ReturnType<typeof createContingencies>;
