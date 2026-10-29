import type { DgiiEnvironment, DocumentStatus, SubmissionStatus } from '@billingsoft/shared';
import mongoose, { type ClientSession, type HydratedDocument, type Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import {
  currentOrganizationId,
  findOrganizationsWithWork,
  runWithTenant,
} from '../../tenancy/tenantContext';
import type { DgiiClient, DgiiMessage, DgiiStatus } from '../dgii/dgiiClient';
import type { DocumentEventPublisher } from '../documents/documentEvents';
import { EcfDocument } from '../documents/ecfDocument.model';
import { DgiiSubmission, type DgiiSubmissionAttributes } from './dgiiSubmission.model';

/**
 * Transmission (implementation plans 3.2, 4.3; BILLINGSOFT_ARCHITECTURE.md §3.4, §4.2): sends a
 * stored document to DGII exactly as stored, by the route DGII requires for it, records the
 * submission, and polls DGII for the verdict of those that get a TrackId. Every answer that says
 * something new is kept in the submission's history, and the document's status follows it. DGII
 * publishes no rate limits (§2.4), so polling is conservative: a first look after 2 seconds (DGII's
 * stated average validation is 200 ms), then twice as long each time up to 5 minutes, for at most
 * 24 hours.
 */

export const FIRST_POLL_DELAY_MS = 2_000;
export const MAX_POLL_DELAY_MS = 5 * 60_000;
/** After this long without a verdict a submission is `unresolved`, for a person to look into. */
export const POLL_GIVE_UP_MS = 24 * 60 * 60_000;
/** A claimed submission is not claimed again for this long: longer than one DGII call can take. */
const CLAIM_LEASE_MS = 60_000;

/** Who the polling job acts as. */
const POLLING_ACTOR = 'system:dgii-polling';

export type SubmissionDocument = HydratedDocument<DgiiSubmissionAttributes>;

/** How long to wait for the next poll once `polls` polls have been made: 2 s, 4 s, 8 s… 5 min. */
export function pollDelay(polls: number): number {
  return Math.min(FIRST_POLL_DELAY_MS * 2 ** polls, MAX_POLL_DELAY_MS);
}

/** DGII's final verdicts, as submission statuses; anything else means "ask again". */
const VERDICTS: Partial<Record<DgiiStatus, SubmissionStatus>> = {
  accepted: 'accepted',
  conditionally_accepted: 'conditionally_accepted',
  rejected: 'rejected',
};

/** The document is not one of the current tenant's signed, unsent documents. */
export class DocumentNotSubmittableError extends Error {
  constructor(readonly documentId: Types.ObjectId) {
    super(`Document ${String(documentId)} is not a signed document waiting to be sent`);
    this.name = 'DocumentNotSubmittableError';
  }
}

export interface SubmitRequest {
  documentId: Types.ObjectId;
  /** Who or what submits it: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
  actor: string;
}

export interface TransmissionDependencies {
  /** DGII's services of an environment: a document goes to the one it was issued for. */
  clients: (
    environment: DgiiEnvironment,
  ) => Pick<DgiiClient, 'submitEcf' | 'submitRfce' | 'result'>;
  logger: Logger;
  now: () => Date;
  /** Tells the Organization's webhook about each verdict. */
  events?: WebhookEmitter;
  /** Tells the dashboards open on the Organization that a document changed status. */
  documentEvents?: DocumentEventPublisher;
}

export function createTransmission({
  clients,
  logger,
  now,
  events,
  documentEvents,
}: TransmissionDependencies) {
  const statusChanged = (
    organizationId: Types.ObjectId | string,
    documentId: Types.ObjectId,
    status: DocumentStatus,
  ) =>
    documentEvents?.publish({
      organizationId: String(organizationId),
      documentId: String(documentId),
      status,
    });

  /** One entry of a submission's history. */
  const answer = (
    dgiiStatus: DgiiStatus | 'received',
    { messages = [], sequenceUsed }: { messages?: DgiiMessage[]; sequenceUsed?: boolean } = {},
  ) => ({ at: now(), dgiiStatus, messages, sequenceUsed });

  type Answer = ReturnType<typeof answer>;

  /** A final status, with DGII's messages when it sent any. */
  const verdictFields = (status: SubmissionStatus, messages?: DgiiMessage[]) => ({
    status,
    ...(messages && { messages }),
    resolvedAt: now(),
  });

  /** Tells the webhook of DGII's verdict, if it is one (not `unresolved`). */
  async function announce(
    status: SubmissionStatus,
    submission: { documentId: Types.ObjectId; encf: string; trackId?: string | null },
    messages?: DgiiMessage[],
  ) {
    if (status !== 'accepted' && status !== 'rejected' && status !== 'conditionally_accepted') {
      return;
    }
    await events?.emit(`document.${status}`, {
      documentId: String(submission.documentId),
      encf: submission.encf,
      status,
      trackId: submission.trackId ?? undefined,
      messages: messages ?? [],
    });
  }

  const setDocumentStatus = (
    documentId: Types.ObjectId,
    status: SubmissionStatus,
    session: ClientSession,
  ) =>
    EcfDocument.updateOne(
      { _id: documentId },
      { $set: { status, statusChangedAt: now() } },
      { session },
    );

  /**
   * Submits one of the current tenant's signed, unsent documents, exactly as stored. A type 32
   * under DOP 250,000 goes as its summary to Recepción FC, whose verdict is recorded at once;
   * anything else goes to Recepción, and the TrackId it returns is polled by `pollDue`. Throws
   * `DocumentNotSubmittableError` for any other document, and `DgiiRequestError` when DGII refuses
   * the submission itself: the document is then `signed` again, to be sent later.
   */
  async function submit({ documentId, actor }: SubmitRequest): Promise<SubmissionDocument> {
    const organizationId = String(currentOrganizationId('Submitting to DGII'));
    // Claimed atomically: two submissions of one document, or a submission racing its
    // cancellation (ANECF), cannot both proceed.
    const document = await EcfDocument.findOneAndUpdate(
      { _id: documentId, status: 'signed' },
      { $set: { status: 'in_process', statusChangedAt: now() } },
      { returnDocument: 'after' },
    );
    if (!document) throw new DocumentNotSubmittableError(documentId);
    statusChanged(organizationId, documentId, 'in_process');

    const { environment } = document;
    const client = clients(environment);
    const base = {
      documentId,
      environment,
      encf: document.encf,
      submittedAt: now(),
      submittedBy: actor,
    };
    let sent;
    try {
      sent = document.summaryXml
        ? { rfce: await client.submitRfce(document.fileName, document.summaryXml) }
        : { trackId: await client.submitEcf(document.fileName, document.xml) };
    } catch (err) {
      await EcfDocument.updateOne(
        { _id: documentId, status: 'in_process' },
        { $set: { status: 'signed', statusChangedAt: now() } },
      );
      statusChanged(organizationId, documentId, 'signed');
      throw err;
    }

    if ('trackId' in sent) {
      logger.info({ organizationId, encf: document.encf, trackId: sent.trackId }, 'e-CF submitted');
      return DgiiSubmission.create({
        ...base,
        route: 'ecf',
        trackId: sent.trackId,
        status: 'in_process',
        nextPollAt: new Date(now().getTime() + pollDelay(0)),
        history: [answer('received')],
      });
    }

    // Recepción FC answers on receipt; there is no TrackId to come back for.
    const { rfce } = sent;
    const status = VERDICTS[rfce.status] ?? 'unresolved';
    if (status === 'unresolved') {
      logger.error(
        { organizationId, encf: document.encf, dgiiStatus: rfce.status },
        'DGII gave an RFCE no verdict',
      );
    }
    const recorded = await mongoose.connection.transaction(async (session) => {
      const [submission] = await DgiiSubmission.create(
        [
          {
            ...base,
            route: 'rfce',
            sequenceUsed: rfce.sequenceUsed,
            ...verdictFields(status, rfce.messages),
            history: [answer(rfce.status, rfce)],
          },
        ],
        { session },
      );
      await setDocumentStatus(documentId, status, session);
      return submission!;
    });
    statusChanged(organizationId, documentId, status);
    await announce(status, { documentId, encf: document.encf }, rfce.messages);
    return recorded;
  }

  /** The polling job's filter: in-process submissions, to any environment, whose poll is due. */
  const due = () => ({
    status: 'in_process' as const,
    nextPollAt: { $lte: now() },
  });

  /**
   * Claims the current tenant's next due submission: moves its next poll past the lease in the same
   * atomic update, so a second poller (another instance) cannot claim it meanwhile.
   */
  const claim = () =>
    DgiiSubmission.findOneAndUpdate(
      due(),
      { $set: { nextPollAt: new Date(now().getTime() + CLAIM_LEASE_MS) } },
      { sort: { nextPollAt: 1 }, returnDocument: 'after' },
    );

  /** Records a final status on the submission and on its document, together. */
  async function resolve(
    submission: SubmissionDocument,
    status: SubmissionStatus,
    fields: Record<string, unknown>,
    entry?: Answer,
  ) {
    await mongoose.connection.transaction(async (session) => {
      await submission.updateOne(
        {
          $set: { polls: submission.polls + 1, ...fields, ...verdictFields(status) },
          $unset: { nextPollAt: 1 },
          ...(entry && { $push: { history: entry } }),
        },
        { session },
      );
      await setDocumentStatus(submission.documentId, status, session);
    });
    statusChanged(submission.organizationId, submission.documentId, status);
    await announce(status, submission, (fields.messages as DgiiMessage[] | undefined) ?? undefined);
  }

  /**
   * After a poll without a verdict: the next one, keeping DGII's answer if it says something new;
   * or `unresolved` once polling has gone on too long.
   */
  async function reschedule(submission: SubmissionDocument, entry?: Answer) {
    const isNew = entry && submission.history.at(-1)?.dgiiStatus !== entry.dgiiStatus;
    if (now().getTime() - submission.submittedAt.getTime() >= POLL_GIVE_UP_MS) {
      logger.error(
        {
          organizationId: String(submission.organizationId),
          encf: submission.encf,
          trackId: submission.trackId,
        },
        'DGII gave no verdict within 24 hours; the submission needs attention',
      );
      await resolve(
        submission,
        'unresolved',
        entry ? { messages: entry.messages } : {},
        isNew ? entry : undefined,
      );
      return;
    }
    const polls = submission.polls + 1;
    await submission.updateOne({
      $set: {
        polls,
        nextPollAt: new Date(now().getTime() + pollDelay(polls)),
        ...(entry && { messages: entry.messages }),
      },
      ...(isNew && { $push: { history: entry } }),
    });
  }

  /** Asks DGII for one submission's verdict and records it. Throws when DGII could not be asked. */
  async function poll(submission: SubmissionDocument): Promise<void> {
    let result;
    try {
      result = await clients(submission.environment).result(submission.trackId!);
    } catch (err) {
      await reschedule(submission);
      throw err;
    }

    const status = VERDICTS[result.status];
    if (!status) {
      // En proceso, or not found yet: ask again later.
      await reschedule(submission, answer(result.status, result));
      return;
    }
    await resolve(
      submission,
      status,
      {
        messages: result.messages,
        sequenceUsed: result.sequenceUsed,
        dgiiReceivedAt: result.receivedAt,
      },
      answer(result.status, result),
    );
    logger.info(
      {
        organizationId: String(submission.organizationId),
        encf: submission.encf,
        trackId: submission.trackId,
        status,
      },
      'DGII verdict received',
    );
  }

  /**
   * Polls the current tenant's due submissions, oldest first. Stops at the first one DGII cannot be
   * asked about (DGII down, no session): the rest would fail the same way, so they wait for the next
   * run. Returns how many were polled.
   */
  async function pollOrganization(): Promise<number> {
    let polled = 0;
    for (let submission = await claim(); submission; submission = await claim()) {
      polled += 1;
      try {
        await poll(submission);
      } catch (err) {
        logger.warn(
          { err, organizationId: String(submission.organizationId), trackId: submission.trackId },
          'Could not poll DGII; trying again later',
        );
        break;
      }
    }
    return polled;
  }

  /**
   * The polling job (BILLINGSOFT_ARCHITECTURE.md §5.1.1): finds the Organizations with due
   * submissions in platform mode, then polls each one's inside its own tenant context, with its own
   * DGII session. Returns how many submissions were polled.
   */
  async function pollDue(): Promise<number> {
    const organizationIds = await findOrganizationsWithWork(
      { reason: 'find DGII submissions due for polling', actor: POLLING_ACTOR, logger },
      () => DgiiSubmission.distinct('organizationId', due()),
    );
    let polled = 0;
    for (const organizationId of organizationIds) {
      polled += await runWithTenant(organizationId, pollOrganization);
    }
    return polled;
  }

  /**
   * Asks DGII now for the verdict of the current tenant's document, if it is waiting for one (the
   * API's "refresh status"). Throws when DGII could not be asked.
   */
  async function refresh(documentId: Types.ObjectId): Promise<void> {
    const submission = await DgiiSubmission.findOne({
      documentId,
      status: 'in_process',
      route: 'ecf',
    });
    if (submission) await poll(submission);
  }

  return { submit, pollDue, refresh };
}

export type Transmission = ReturnType<typeof createTransmission>;
