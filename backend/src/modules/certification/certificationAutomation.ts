import {
  CERTIFICATION_SOFTWARE,
  DGII_PEER_URLS,
  PORTAL_STEP_COUNT,
  stageOfPortalStep,
  type AutomationActivity,
  type AutomationHint,
  type AutomationPhase,
  type AutomationProgress,
  type CertificationSet,
  type SetProgress,
  type SimulationProgress,
  type SimulationRequirementId,
} from '@billingsoft/shared';
import mongoose, { type Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { SecretBox } from '../../lib/secretBox';
import { findOrganizationsWithWork, runWithTenant } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { Certificate } from '../certificates/certificate.model';
import { SigningRefusedError, type CertificateCustody } from '../certificates/certificateCustody';
import { certificateState } from '../certificates/certificateState';
import { XmlSigningError } from '../dgii/xmlSignature';
import { currentEnvironment } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { Certification, SetDocument, type CertificationAttributes } from './certification.model';
import type { PrintedRepresentation, SimulationInvoice } from './simulation';
import {
  PortalAuthError,
  PortalError,
  PortalExportError,
  PortalUnavailableError,
  type ConsumerInvoiceStep,
  type PortalClient,
  type PortalSession,
} from './portalClient';
import { createPortalFileSigning } from './portalFiles';
import { meaningOf } from './portalMessages';

/**
 * The automated certification (BILLINGSOFT_ARCHITECTURE.md §3.5): BillingSoft signs in to DGII's
 * certification portal as the Organization, reads the step it is at and does what that step asks.
 * It runs in the background (`runDue`, a periodic job), so the Organization can leave the page;
 * before each thing it does in the portal it records what (`activity`), which is what the dashboard
 * shows. What it knows how to fix (the portal unreachable or signed out, a file DGII found
 * malformed) it fixes and tries again by itself; it stops only on what the Organization must fix,
 * with DGII's words and a hint, and goes on when the Organization retries.
 */

/** How often the job looks for automations due a run. */
export const AUTOMATION_JOB_INTERVAL_MS = 5_000;
/** How long a run holds an automation: longer than any run takes, short enough to recover a crash. */
const RUN_LOCK_MS = 5 * 60_000;
/** How often the portal is checked while DGII reviews the application. */
const REVIEW_CHECK_INTERVAL_MS = 60_000;
/** The same, once the tests were sent: DGII answers them in moments. */
const TESTS_REVIEW_CHECK_INTERVAL_MS = 15_000;
/** Between asking DGII for its verdict on a document it is still validating (as the wizard's page does). */
const VERDICT_POLL_INTERVAL_MS = 2_000;
/** How long a run keeps sending a set before the next run takes over: well under the run's lock. */
const SENDING_RUN_MS = 2 * 60_000;
/** The wait after the first failure to reach the portal, doubled after each further one. */
const UNAVAILABLE_RETRY_MS = 30_000;
/** Failures to reach the portal in a row after which the Organization is told instead. */
const MAX_UNAVAILABLE_FAILURES = 5;
/** Times the application is generated and sent before an error BillingSoft fixes is reported. */
const MAX_APPLICATION_ATTEMPTS = 2;
/** The software the application declares; the portal adds the scheme and the paths to the hosts. */
const SOFTWARE = {
  name: CERTIFICATION_SOFTWARE.name,
  version: CERTIFICATION_SOFTWARE.version,
  receptionHost: new URL(DGII_PEER_URLS.reception).host,
  approvalHost: new URL(DGII_PEER_URLS.approval).host,
};

const ACTIVE_PHASES = ['running', 'waiting'] as const;

/** The tests of each portal step that has them: the set BillingSoft sends to DGII's services. */
const TEST_SET_OF_STEP: Partial<Record<number, CertificationSet>> = { 2: 'data', 3: 'approvals' };

/** The portal step of the simulation: the documents issued as the Organization's own. */
const SIMULATION_STEP = 4;
/** The portal steps of the simulation's printed representations: sending them, DGII validating them. */
const PRINTED_STEP = 5;
const PRINTED_VALIDATION_STEP = 6;
/** The portal steps of the sworn declaration, and of DGII checking the RNC's status after it. */
const DECLARATION_STEP = 13;
/** The portal steps that confirm the URLs of the Organization's services: the test and the production ones. */
const TEST_URLS_STEP = 7;
const PRODUCTION_URLS_STEP = 12;
/**
 * The portal steps where DGII is asked to send its test documents to the Organization's services
 * (e-CFs, then commercial approvals), and the ones after each, while DGII sends them and checks the
 * answers.
 */
const RECEPTION_TEST_STEPS = [8, 10];
const RECEPTION_VERDICT_STEPS = [9, 11];
const STATUS_CHECK_STEP = 14;

/** A consumer invoice for the portal, and what to record once it was uploaded. */
interface InvoiceToUpload {
  fileName: string;
  xml: string;
  uploaded(): Promise<void>;
}

/** How a kind of the simulation is named in what the Organization is told. */
const kindLabel = (id: SimulationRequirementId) =>
  id === '32_large'
    ? 'e-CF 32 de RD$ 250,000 o más'
    : id === '32_summary'
      ? 'Resumen de factura de consumo 32'
      : `e-CF ${id}`;

/** Who the automation signs for: whoever started it. */
const requestedBy = (automation: StoredAutomation) =>
  automation.requestedBy ?? 'system:certification-automation';

const conflict = (message: string) => new AppError(409, 'CONFLICT', message);

type StoredAutomation = CertificationAttributes['automation'];

/** Where the automation stands, as the dashboard shows it. */
export function automationProgressOf(
  automation: StoredAutomation | undefined,
  hasPortalPassword: boolean,
): AutomationProgress {
  const phase: AutomationPhase = automation?.phase ?? 'idle';
  return {
    phase: !hasPortalPassword && phase !== 'complete' ? 'needs_password' : phase,
    activity: automation?.activity ?? undefined,
    portalStep: automation?.portalStep ?? undefined,
    message: automation?.message ?? undefined,
    hint: automation?.hint ?? undefined,
    updatedAt: automation?.updatedAt?.toISOString(),
  };
}

/** The wizard's engine for DGII's test sets (certification.service.ts), which the automation drives. */
export interface CertificationSets {
  importSet(set: CertificationSet, xlsx: Uint8Array, actor: string): Promise<SetProgress>;
  advance(set: CertificationSet): Promise<SetProgress>;
  advanceSimulation(retry: boolean, actor: string): Promise<SimulationProgress>;
  pendingSimulationInvoices(): Promise<SimulationInvoice[]>;
  simulationPrintedRepresentations(): Promise<PrintedRepresentation[]>;
  simulationInvoiceUploaded(id: SimulationInvoice['id']): Promise<void>;
}

export interface CertificationAutomationDependencies {
  portal: PortalClient;
  sets: CertificationSets;
  /** Seals the portal password for storage. */
  secrets: SecretBox;
  custody: Pick<CertificateCustody, 'sign'>;
  /** Tells the Organization's webhook when the process moves on or needs a person. */
  events?: WebhookEmitter;
  logger: Logger;
  now: () => Date;
  /** Waits that long; what the run does while DGII validates a document. */
  wait?: (ms: number) => Promise<void>;
}

/** What one run ends with: the automation's next phase and what it says. */
interface Outcome {
  phase: Exclude<AutomationPhase, 'needs_password'>;
  activity: AutomationActivity;
  /** DGII's or the portal's words for the error it stopped on (`blocked`). */
  message?: string;
  hint?: AutomationHint;
  /** When to run again (`running` and `waiting`). */
  runAgainInMs?: number;
  /** The portal could not be reached this many times in a row (none, unless it just failed). */
  failures?: number;
}

/** What the Organization can do about DGII's `message`, when it is something only it can fix. */
function hintFor(message: string): AutomationHint {
  const meaning = meaningOf(message);
  return meaning.kind === 'needs_organization' ? meaning.hint : 'support';
}

export function createCertificationAutomation({
  portal,
  sets,
  secrets,
  custody,
  events,
  logger,
  now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: CertificationAutomationDependencies) {
  const signPortalFile = createPortalFileSigning({ custody });

  async function requireAutomated() {
    const certification = await Certification.findOne().select('+portalPassword');
    if (!certification) throw conflict('Inicie primero el proceso de certificación.');
    if (certification.mode !== 'automated') {
      throw conflict('La certificación automática no está activada.');
    }
    return certification;
  }

  /** Keeps the password of the Organization's DGII certification portal account, sealed. */
  async function savePortalPassword(password: string): Promise<void> {
    const certification = await requireAutomated();
    certification.portalPassword = secrets.encrypt(password);
    // A password refused before is replaced: the step that needed it can run again.
    if (certification.automation.activity === 'password_rejected') {
      certification.automation.activity = undefined;
      certification.automation.message = undefined;
      certification.automation.hint = undefined;
    }
    await certification.save();
  }

  /**
   * Starts the automation, or continues it: after a pause, where it was; after it stopped on an
   * error, doing that step again from the start (the Organization fixed what it was told).
   * `actor` is who asked, which the signatures it makes are recorded under.
   */
  async function start(actor: string): Promise<void> {
    const certification = await requireAutomated();
    if (!certification.portalPassword) {
      throw conflict('Escriba primero la contraseña del portal de certificación de la DGII.');
    }
    if ((await currentEnvironment()) !== 'certecf') {
      throw conflict('La certificación se hace en el ambiente de certificación de la DGII.');
    }
    const certificate = await Certificate.findOne({ status: 'active' });
    if (!certificate || !['valid', 'expiring'].includes(certificateState(certificate, now()))) {
      throw conflict('La organización no tiene un certificado vigente con el que firmar.');
    }
    const { automation } = certification;
    if (automation.phase === 'blocked') {
      automation.applicationSubmittedAt = undefined;
      automation.printedSubmittedAt = undefined;
      automation.declarationSubmittedAt = undefined;
      automation.actedStep = undefined;
      automation.logsBefore = undefined;
      automation.applicationAttempts = 0;
    }
    automation.phase = 'running';
    automation.activity = 'starting';
    automation.message = undefined;
    automation.hint = undefined;
    automation.failures = 0;
    automation.nextRunAt = now();
    automation.requestedBy = actor;
    automation.updatedAt = now();
    await certification.save();
  }

  /** Pauses the automation; a run in progress finishes what it is doing and stops there. */
  async function pause(): Promise<void> {
    await Certification.updateOne(
      { 'automation.phase': { $in: ACTIVE_PHASES } },
      { $set: { 'automation.phase': 'idle', 'automation.updatedAt': now() } },
    );
  }

  /** Records what the automation does or did, unless it was paused meanwhile. */
  async function record(fields: Partial<Record<keyof StoredAutomation, unknown>>) {
    const set: Record<string, unknown> = { 'automation.updatedAt': now() };
    const unset: Record<string, ''> = {};
    for (const [field, value] of Object.entries(fields)) {
      if (value === undefined) unset[`automation.${field}`] = '';
      else set[`automation.${field}`] = value;
    }
    await Certification.updateOne(
      { mode: 'automated', 'automation.phase': { $in: ACTIVE_PHASES } },
      { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
    );
  }

  const doing = (activity: AutomationActivity) => record({ phase: 'running', activity });

  /** The application is done again from the start, unless it was already tried enough. */
  async function retryApplication(reason: string) {
    const attempts = (await Certification.findOne())?.automation.applicationAttempts ?? 0;
    if (attempts >= MAX_APPLICATION_ATTEMPTS) return undefined;
    logger.warn({ reason }, 'Generating and sending the certification application again');
    await record({ applicationSubmittedAt: undefined, logsBefore: undefined });
    return { phase: 'running', activity: 'retrying_application', runAgainInMs: 0 } as const;
  }

  /** The first error the portal logged since `before`, if any: DGII's answer to what was sent. */
  function refusalAfter(logs: string[], before: readonly string[] | null | undefined) {
    const known = new Set(before);
    return logs
      .filter((log) => !known.has(log))
      .map((log) => ({ log, meaning: meaningOf(log) }))
      .find(({ meaning }) => meaning.kind !== 'info');
  }

  /**
   * Waiting for DGII's answer to what was sent: the first error it logged for the step since then
   * stops the automation (`rejected` says what for), with DGII's words; with none, DGII is still
   * reviewing it.
   */
  function awaitingVerdict(
    logs: string[],
    before: readonly string[] | null | undefined,
    rejected: AutomationActivity,
    checkAgainInMs: number,
  ): Outcome {
    const refusal = refusalAfter(logs, before);
    if (!refusal) {
      return { phase: 'waiting', activity: 'awaiting_review', runAgainInMs: checkAgainInMs };
    }
    return {
      phase: 'blocked',
      activity: rejected,
      message: refusal.log,
      hint: hintFor(refusal.log),
    };
  }

  /**
   * Step 1: the application, generated by the portal, signed and uploaded; then DGII reviews it.
   * DGII's answer is the first error it logs for the step after the upload: a file it found
   * malformed is sent again, anything else is the Organization's to fix. Other messages are only
   * information.
   */
  async function application(
    session: PortalSession,
    logs: string[],
    automation: StoredAutomation,
  ): Promise<Outcome> {
    if (automation.applicationSubmittedAt) {
      const refusal = refusalAfter(logs, automation.logsBefore);
      if (!refusal) {
        return {
          phase: 'waiting',
          activity: 'awaiting_review',
          runAgainInMs: REVIEW_CHECK_INTERVAL_MS,
        };
      }
      if (refusal.meaning.kind === 'fixable') {
        const retrying = await retryApplication(refusal.log);
        if (retrying) return retrying;
      }
      return {
        phase: 'blocked',
        activity: 'application_rejected',
        message: refusal.log,
        hint: hintFor(refusal.log),
      };
    }

    await record({ applicationAttempts: (automation.applicationAttempts ?? 0) + 1 });
    await doing('generating_application');
    const exported = await session.exportApplication(SOFTWARE);
    await doing('signing_application');
    const signed = await signPortalFile('application', exported, requestedBy(automation));
    await doing('uploading_application');
    await session.submitApplication(signed.xml);
    await record({ applicationSubmittedAt: now(), logsBefore: logs });
    return {
      phase: 'waiting',
      activity: 'awaiting_review',
      runAgainInMs: REVIEW_CHECK_INTERVAL_MS,
    };
  }

  /**
   * Takes the tests DGII made out for the Organization, signs them and keeps them, ready to send.
   * DGII validates only the numbers of its own set, and makes a new one when it rejected a document
   * (the old one is not valid any more), so it is downloaded again after each rejection.
   */
  async function importTestSet(
    set: CertificationSet,
    session: PortalSession,
    automation: StoredAutomation,
  ): Promise<Outcome> {
    await doing('preparing_test_set');
    await sets.importSet(set, await session.downloadTestSet(set), requestedBy(automation));
    return { phase: 'running', activity: 'sending_test_set', runAgainInMs: 0 };
  }

  /**
   * Uploads consumer invoices to the portal, which asks for them once DGII has accepted their
   * summaries; then DGII's answer is the first error the portal logs. Nothing is said while it has
   * none. Starting again after an error takes what it said as answered.
   */
  async function uploadInvoices(
    step: ConsumerInvoiceStep,
    session: PortalSession,
    pending: InvoiceToUpload[],
    logs: string[],
    automation: StoredAutomation,
    restarted: boolean,
  ): Promise<Outcome | undefined> {
    if (pending.length > 0) {
      await doing('uploading_consumer_invoices');
      await record({ logsBefore: logs });
      for (const invoice of pending) {
        await session.uploadConsumerInvoice(step, invoice.fileName, invoice.xml);
        await invoice.uploaded();
      }
      return {
        phase: 'waiting',
        activity: 'awaiting_review',
        runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
      };
    }
    if (restarted) {
      await record({ logsBefore: logs });
      return undefined;
    }
    const refusal = refusalAfter(logs, automation.logsBefore);
    if (!refusal) return undefined;
    return {
      phase: 'blocked',
      activity: 'test_set_rejected',
      message: refusal.log,
      hint: hintFor(refusal.log),
    };
  }

  /** The consumer invoices of the data set the portal has not been given. */
  async function dataSetInvoices(): Promise<InvoiceToUpload[]> {
    const invoices = await SetDocument.find({
      set: 'data',
      kind: 'consumer',
      status: 'ready',
    }).sort({ createdAt: 1, _id: 1 });
    return invoices.map(({ _id, fileName, xml }) => ({
      fileName,
      xml,
      uploaded: async () => {
        await SetDocument.updateOne({ _id }, { status: 'in_process' });
      },
    }));
  }

  /**
   * Keeps taking `step`s the way the wizard's page does: one after another (each sends a document
   * or asks for DGII's verdict on one), pausing a moment only while DGII is validating, until it
   * is finished, the run has had its time, or the automation was paused.
   */
  async function keepGoing<T>(
    step: () => Promise<T>,
    outlook: (progress: T) => 'finished' | 'validating' | 'sending',
  ): Promise<T> {
    const until = now().getTime() + SENDING_RUN_MS;
    for (;;) {
      const progress = await step();
      const next = outlook(progress);
      if (
        next === 'finished' ||
        now().getTime() >= until ||
        !(await Certification.exists({
          mode: 'automated',
          'automation.phase': { $in: ACTIVE_PHASES },
        }))
      ) {
        return progress;
      }
      if (next === 'validating') await wait(VERDICT_POLL_INTERVAL_MS);
    }
  }

  const send = (set: CertificationSet) =>
    keepGoing(
      () => sets.advance(set),
      ({ phase, documents }) =>
        phase === 'complete' || phase === 'blocked'
          ? 'finished'
          : documents.some(({ status }) => status === 'in_process')
            ? 'validating'
            : 'sending',
    );

  /**
   * Steps 2 and 3: the tests. BillingSoft builds and signs the documents from the set DGII made
   * out for the Organization (downloaded from the portal), sends them to DGII's services one at a time (the wizard's engine) and, for the
   * consumer invoices, uploads them to the portal. A document DGII rejects stops it: DGII's rules
   * ask for a new set, which is made when the Organization starts again.
   */
  async function tests(
    set: CertificationSet,
    session: PortalSession,
    logs: string[],
    automation: StoredAutomation,
    restarted: boolean,
  ): Promise<Outcome> {
    if (!(await SetDocument.exists({ set }))) return importTestSet(set, session, automation);

    const progress = await send(set);
    if (progress.phase === 'blocked') {
      if (restarted) return importTestSet(set, session, automation);
      const rejected = progress.documents.find(({ status }) => status === 'rejected')!;
      const message = [`${rejected.key}:`, ...rejected.messages].join(' ');
      return {
        phase: 'blocked',
        activity: 'test_set_rejected',
        message,
        hint: hintFor(message),
      };
    }
    if (progress.phase !== 'complete') {
      return { phase: 'running', activity: 'sending_test_set', runAgainInMs: 0 };
    }
    const consumer =
      set === 'data'
        ? await uploadInvoices(
            'tests',
            session,
            await dataSetInvoices(),
            logs,
            automation,
            restarted,
          )
        : undefined;
    return (
      consumer ?? {
        phase: 'waiting',
        activity: 'awaiting_review',
        runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
      }
    );
  }

  /** The first kind of the simulation DGII rejected, with its reasons. */
  const rejectionOf = ({ requirements }: SimulationProgress) => {
    const { id, messages } = requirements.find(({ status }) => status === 'rejected')!;
    return [`${kindLabel(id)}:`, ...messages].join(' ');
  };

  /**
   * Step 4: the simulation. BillingSoft issues the documents DGII asks for as the Organization's
   * own (the wizard's engine), sends them one after
   * another, and uploads the consumer invoices when their summaries are accepted. A kind DGII
   * rejects stops it; it goes on, issuing that kind again, when the Organization starts again.
   */
  async function simulation(
    session: PortalSession,
    logs: string[],
    automation: StoredAutomation,
    restarted: boolean,
  ): Promise<Outcome> {
    const actor = requestedBy(automation);
    let retry = restarted;
    const progress = await keepGoing(
      async () => {
        const next = await sets.advanceSimulation(retry, actor);
        retry = false;
        return next;
      },
      ({ phase }) =>
        phase === 'complete' || phase === 'blocked'
          ? 'finished'
          : phase === 'waiting'
            ? 'validating'
            : 'sending',
    );
    if (progress.phase === 'blocked') {
      const message = rejectionOf(progress);
      return { phase: 'blocked', activity: 'test_set_rejected', message, hint: hintFor(message) };
    }
    if (progress.phase !== 'complete') {
      return { phase: 'running', activity: 'sending_test_set', runAgainInMs: 0 };
    }
    const pending = (await sets.pendingSimulationInvoices()).map(({ id, fileName, xml }) => ({
      fileName,
      xml,
      uploaded: () => sets.simulationInvoiceUploaded(id),
    }));
    const upload = await uploadInvoices(
      'simulation',
      session,
      pending,
      logs,
      automation,
      restarted,
    );
    return (
      upload ?? {
        phase: 'waiting',
        activity: 'awaiting_review',
        runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
      }
    );
  }

  /**
   * Step 5: the printed representations of the simulation's e-CFs, rendered as PDFs from the
   * documents DGII accepted and uploaded together; then DGII validates them (step 6). DGII's answer
   * is the first error it logs for the step after the upload: a print it found wrong (its QR, its
   * format) is not something BillingSoft can tell how to fix, so it stops, and goes on when the
   * Organization starts again.
   */
  async function printedRepresentations(
    session: PortalSession,
    logs: string[],
    automation: StoredAutomation,
  ): Promise<Outcome> {
    if (automation.printedSubmittedAt) {
      return awaitingVerdict(
        logs,
        automation.logsBefore,
        'printed_rejected',
        TESTS_REVIEW_CHECK_INTERVAL_MS,
      );
    }

    await doing('generating_printed');
    const files = await sets.simulationPrintedRepresentations();
    await doing('uploading_printed');
    await session.uploadPrintedRepresentations(files);
    await record({ printedSubmittedAt: now(), logsBefore: logs });
    return {
      phase: 'waiting',
      activity: 'awaiting_review',
      runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
    };
  }

  /**
   * Step 13: the sworn declaration, generated by the portal, signed with the Organization's
   * certificate and uploaded; then DGII validates the representative (their relation to the RNC
   * and their standing in the Oficina Virtual). DGII's answer is the first error it logs for the
   * step after the upload; it is the Organization's to fix, and the declaration is sent again when
   * it starts again.
   */
  async function declaration(
    session: PortalSession,
    logs: string[],
    automation: StoredAutomation,
  ): Promise<Outcome> {
    if (automation.declarationSubmittedAt) {
      return awaitingVerdict(
        logs,
        automation.logsBefore,
        'declaration_rejected',
        TESTS_REVIEW_CHECK_INTERVAL_MS,
      );
    }

    await doing('generating_declaration');
    const exported = await session.exportDeclaration();
    await doing('signing_declaration');
    const signed = await signPortalFile('declaration', exported, requestedBy(automation));
    await doing('uploading_declaration');
    await session.submitDeclaration(signed.xml);
    await record({ declarationSubmittedAt: now(), logsBefore: logs });
    return {
      phase: 'waiting',
      activity: 'awaiting_review',
      runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
    };
  }

  /**
   * Steps 7 and 12 (confirming the URLs of the Organization's services) and 8 and 10 (asking DGII
   * to test them): BillingSoft's services are the same for everyone, so it does what the portal
   * asks once (`act`), and then DGII's answer is the first error it logs for the step. Starting
   * again after an error does it again (`start` forgets it was done).
   */
  async function communication(
    portalStep: number,
    activity: AutomationActivity,
    act: () => Promise<void>,
    logs: string[],
    automation: StoredAutomation,
  ): Promise<Outcome> {
    if (automation.actedStep === portalStep) {
      return awaitingVerdict(
        logs,
        automation.logsBefore,
        'communication_rejected',
        TESTS_REVIEW_CHECK_INTERVAL_MS,
      );
    }
    await doing(activity);
    await record({ logsBefore: logs });
    await act();
    await record({ actedStep: portalStep });
    return {
      phase: 'waiting',
      activity: 'awaiting_review',
      runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
    };
  }

  /**
   * Steps 9 and 11: DGII sends its test documents to the Organization's services (the receiver
   * answers by itself) and the portal moves on once they were answered well. The first error it
   * logs stops the automation, with DGII's words; starting again takes what it said as answered.
   */
  async function receptionVerdict(
    logs: string[],
    automation: StoredAutomation,
    restarted: boolean,
  ): Promise<Outcome> {
    if (restarted) {
      await record({ logsBefore: logs });
      return {
        phase: 'waiting',
        activity: 'awaiting_review',
        runAgainInMs: TESTS_REVIEW_CHECK_INTERVAL_MS,
      };
    }
    return awaitingVerdict(
      logs,
      automation.logsBefore,
      'communication_rejected',
      TESTS_REVIEW_CHECK_INTERVAL_MS,
    );
  }

  /**
   * Reads the portal's step and does what BillingSoft can there. Getting into the portal and
   * reading where the application stands are not announced: they say nothing the Organization
   * needs, only the things done for the step do.
   */
  async function step(
    certification: Awaited<ReturnType<typeof requireAutomated>>,
  ): Promise<Outcome> {
    const { automation } = certification;
    const organization = await Organization.findById(certification._id);
    if (!organization || !certification.portalPassword) {
      return { phase: 'idle', activity: 'password_rejected' };
    }

    const session = await portal.sessionFor(
      organization.rnc,
      secrets.decrypt(certification.portalPassword),
    );
    const status = await session.status();
    const { step: portalStep, logs } = status;
    await record({ portalStep });

    if (portalStep === PORTAL_STEP_COUNT) {
      // Before the password goes, so a run that failed here can sign in and move it again.
      await moveToProduction(organization._id);
      // Nothing more to do in the portal: the password is not kept longer than it is needed.
      await Certification.updateOne({}, { $unset: { portalPassword: '' } });
      return { phase: 'complete', activity: 'finished' };
    }
    if (portalStep === 1) return application(session, logs, automation);
    // Starting (or retrying) is what the Organization does to go on after an error it was told.
    const restarted = automation.activity === 'starting';
    const set = TEST_SET_OF_STEP[portalStep];
    if (set) return tests(set, session, logs, automation, restarted);
    if (portalStep === SIMULATION_STEP) return simulation(session, logs, automation, restarted);
    if (portalStep === PRINTED_STEP) return printedRepresentations(session, logs, automation);
    if (portalStep === DECLARATION_STEP) return declaration(session, logs, automation);
    if (portalStep === TEST_URLS_STEP || portalStep === PRODUCTION_URLS_STEP) {
      return communication(
        portalStep,
        'confirming_urls',
        () => session.confirmUrls(SOFTWARE),
        logs,
        automation,
      );
    }
    if (RECEPTION_TEST_STEPS.includes(portalStep)) {
      return communication(
        portalStep,
        'starting_reception_test',
        () => session.startReceptionTest(),
        logs,
        automation,
      );
    }
    if (RECEPTION_VERDICT_STEPS.includes(portalStep)) {
      return receptionVerdict(logs, automation, restarted);
    }
    if (portalStep === PRINTED_VALIDATION_STEP || portalStep === STATUS_CHECK_STEP) {
      return {
        phase: 'waiting',
        activity: 'awaiting_review',
        runAgainInMs: REVIEW_CHECK_INTERVAL_MS,
      };
    }
    return { phase: 'blocked', activity: 'step_not_automated' };
  }

  /**
   * DGII's portal shows the process finished: the Organization is authorized to issue, so its
   * documents go to production from now on. Only an Organization still in the certification
   * environment moves (one an operator put back in testing, or already in production, stays), and
   * only the one that did the process this way: in the guided one it is the Organization that says
   * it finished, and an operator moves it. Moving twice changes nothing and tells nobody twice.
   */
  async function moveToProduction(organizationId: Types.ObjectId): Promise<void> {
    const moved = await mongoose.connection.transaction(async (session) => {
      const { modifiedCount } = await Organization.updateOne(
        { _id: organizationId, ambiente: 'certecf' },
        { ambiente: 'ecf' },
        { session },
      );
      if (modifiedCount === 0) return false;
      await recordAudit(
        {
          actor: 'system:certification-automation',
          action: 'organization.moved_to_production',
          details: { ambiente: { from: 'certecf', to: 'ecf' } },
        },
        logger,
        session,
      );
      return true;
    });
    if (!moved) return;
    // It is in production either way: failing to say so must not undo it or stop the process.
    try {
      await events?.emit('organization.certified', { environment: 'ecf' });
    } catch (err) {
      logger.error({ err }, 'Telling the webhook the Organization is certified failed');
    }
  }

  /**
   * What a run that failed ends with: what BillingSoft can fix is tried again (the portal later,
   * a generated file at once); the rest stops with a hint for the Organization.
   */
  async function failed(err: unknown, automation: StoredAutomation): Promise<Outcome> {
    const { failures } = automation;
    if (err instanceof PortalAuthError) {
      await Certification.updateOne({}, { $unset: { portalPassword: '' } });
      return { phase: 'idle', activity: 'password_rejected', message: err.message };
    }
    // The portal, or DGII's services the tests are sent to (which the wizard's engine reports as
    // `DGII_ERROR`), not answering: later may work.
    if (
      err instanceof PortalUnavailableError ||
      (err instanceof AppError && err.code === 'DGII_ERROR')
    ) {
      logger.warn({ err, failures: failures + 1 }, 'The DGII portal could not be used');
      if (failures + 1 >= MAX_UNAVAILABLE_FAILURES) {
        return {
          phase: 'blocked',
          activity: err instanceof PortalUnavailableError ? 'portal_unreachable' : 'portal_error',
          message: err.message,
          hint: err instanceof PortalUnavailableError ? 'portal_down' : hintFor(err.message),
        };
      }
      return {
        phase: 'waiting',
        activity: 'portal_unreachable',
        message: err.message,
        runAgainInMs: UNAVAILABLE_RETRY_MS * 2 ** failures,
        failures: failures + 1,
      };
    }
    if (err instanceof PortalExportError) {
      const retrying = await retryApplication(err.message);
      if (retrying) return retrying;
    }
    if (err instanceof SigningRefusedError) {
      return {
        phase: 'blocked',
        activity: 'portal_error',
        message: 'La organización no tiene un certificado vigente con el que firmar.',
        hint: 'certificate',
      };
    }
    if (err instanceof PortalError) {
      // What the portal gave instead of what was expected is for whoever looks into the logs.
      logger.warn({ err }, 'The DGII portal did not allow the automation to continue');
      return {
        phase: 'blocked',
        activity: 'portal_error',
        message: err.message,
        hint: hintFor(err.message),
      };
    }
    logger.error({ err }, 'The certification automation failed unexpectedly');
    return {
      phase: 'blocked',
      activity: 'portal_error',
      message:
        err instanceof AppError || err instanceof XmlSigningError
          ? err.message
          : 'Ocurrió un error inesperado en BillingSoft.',
      hint: 'support',
    };
  }

  /**
   * Tells the Organization's webhook what a run changed, from what the run recorded: the process
   * reached another stage or finished (`certification.progressed`), or it stopped on something a
   * person has to do (`certification.needs_action`).
   */
  async function announce(portalStepBefore: number | undefined): Promise<void> {
    if (!events) return;
    const certification = await Certification.findOne().select('+portalPassword');
    if (!certification) return;
    // The phase as `GET /v1/certification` reports it, so the two never disagree.
    const { phase, activity, portalStep, message, hint } = automationProgressOf(
      certification.automation,
      !!certification.portalPassword,
    );
    const data = {
      stage: portalStep ? stageOfPortalStep(portalStep) : 'requirements',
      phase,
      activity,
    };
    if (portalStep !== portalStepBefore || phase === 'complete') {
      await events.emit('certification.progressed', data);
    }
    if (phase === 'blocked' || phase === 'needs_password') {
      await events.emit('certification.needs_action', { ...data, message, hint });
    }
  }

  /** One run for the current Organization, if its automation is due and no other run holds it. */
  async function runOne(): Promise<void> {
    const claimed = await Certification.findOneAndUpdate(
      {
        mode: 'automated',
        'automation.phase': { $in: ACTIVE_PHASES },
        'automation.nextRunAt': { $lte: now() },
        $or: [
          { 'automation.lockedUntil': { $exists: false } },
          { 'automation.lockedUntil': { $lte: now() } },
        ],
      },
      { $set: { 'automation.lockedUntil': new Date(now().getTime() + RUN_LOCK_MS) } },
      { returnDocument: 'after' },
    ).select('+portalPassword');
    if (!claimed) return;
    const portalStepBefore = claimed.automation.portalStep ?? undefined;

    let outcome: Outcome;
    try {
      outcome = await step(claimed);
    } catch (err) {
      outcome = await failed(err, claimed.automation);
    }
    await record({
      phase: outcome.phase,
      activity: outcome.activity,
      message: outcome.message,
      hint: outcome.hint,
      nextRunAt:
        outcome.runAgainInMs === undefined
          ? undefined
          : new Date(now().getTime() + outcome.runAgainInMs),
      failures: outcome.failures ?? 0,
    });
    // A pause during the run leaves the outcome unrecorded; the lock goes all the same.
    await Certification.updateOne({}, { $unset: { 'automation.lockedUntil': '' } });
    // The process is recorded: failing to say so must not stop other Organizations' runs.
    await announce(portalStepBefore).catch((err: unknown) => {
      logger.error({ err }, 'Telling the webhook about the certification failed');
    });
  }

  /** Runs every Organization's automation that is due (the background job). */
  async function runDue(): Promise<void> {
    const organizationIds = await findOrganizationsWithWork(
      {
        reason: 'find certification automations due a run',
        actor: 'system:certification-automation',
        logger,
      },
      () =>
        Certification.distinct('organizationId', {
          mode: 'automated',
          'automation.phase': { $in: ACTIVE_PHASES },
          'automation.nextRunAt': { $lte: now() },
        }),
    );
    for (const organizationId of organizationIds) {
      await runWithTenant(organizationId, runOne);
    }
  }

  return { savePortalPassword, start, pause, runDue };
}

export type CertificationAutomation = ReturnType<typeof createCertificationAutomation>;
