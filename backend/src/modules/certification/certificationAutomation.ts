import {
  CERTIFICATION_SOFTWARE,
  DGII_PEER_URLS,
  PORTAL_STEP_COUNT,
  type AutomationActivity,
  type AutomationHint,
  type AutomationPhase,
  type AutomationProgress,
} from '@billingsoft/shared';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { SecretBox } from '../../lib/secretBox';
import { findOrganizationsWithWork, runWithTenant } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { SigningRefusedError, type CertificateCustody } from '../certificates/certificateCustody';
import { certificateState } from '../certificates/certificateState';
import { XmlSigningError } from '../dgii/xmlSignature';
import { currentEnvironment } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import { Certification, type CertificationAttributes } from './certification.model';
import {
  PortalAuthError,
  PortalError,
  PortalExportError,
  PortalUnavailableError,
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
/** How often the portal is checked while DGII reviews what was sent. */
const REVIEW_CHECK_INTERVAL_MS = 60_000;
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
    nextCheckAt:
      phase === 'waiting' && automation?.nextRunAt ? automation.nextRunAt.toISOString() : undefined,
    updatedAt: automation?.updatedAt?.toISOString(),
  };
}

export interface CertificationAutomationDependencies {
  portal: PortalClient;
  /** Seals the portal password for storage. */
  secrets: SecretBox;
  custody: Pick<CertificateCustody, 'sign'>;
  logger: Logger;
  now: () => Date;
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

export function createCertificationAutomation({
  portal,
  secrets,
  custody,
  logger,
  now,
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
      automation.applicationLogs = undefined;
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
    await record({ applicationSubmittedAt: undefined, applicationLogs: undefined });
    return { phase: 'running', activity: 'retrying_application', runAgainInMs: 0 } as const;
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
      const before = new Set(automation.applicationLogs);
      const refusal = logs
        .filter((log) => !before.has(log))
        .map((log) => ({ log, meaning: meaningOf(log) }))
        .find(({ meaning }) => meaning.kind !== 'info');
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
        hint: refusal.meaning.kind === 'needs_organization' ? refusal.meaning.hint : 'support',
      };
    }

    await record({ applicationAttempts: (automation.applicationAttempts ?? 0) + 1 });
    await doing('generating_application');
    const exported = await session.exportApplication(SOFTWARE);
    await doing('signing_application');
    const signed = await signPortalFile(
      'application',
      exported,
      automation.requestedBy ?? 'system:certification-automation',
    );
    await doing('uploading_application');
    await session.submitApplication(signed.xml);
    await record({ applicationSubmittedAt: now(), applicationLogs: logs });
    return {
      phase: 'waiting',
      activity: 'awaiting_review',
      runAgainInMs: REVIEW_CHECK_INTERVAL_MS,
    };
  }

  /** Signs in, reads the portal's step and does what BillingSoft can there. */
  async function step(
    certification: Awaited<ReturnType<typeof requireAutomated>>,
  ): Promise<Outcome> {
    const { automation } = certification;
    const organization = await Organization.findById(certification._id);
    if (!organization || !certification.portalPassword) {
      return { phase: 'idle', activity: 'password_rejected' };
    }

    await doing('signing_in');
    const session = await portal.signIn(
      organization.rnc,
      secrets.decrypt(certification.portalPassword),
    );
    await doing('reading_step');
    const { step: portalStep, logs } = await session.status();
    await record({ portalStep });

    if (portalStep === PORTAL_STEP_COUNT) {
      // Nothing more to do in the portal: the password is not kept longer than it is needed.
      await Certification.updateOne({}, { $unset: { portalPassword: '' } });
      return { phase: 'complete', activity: 'finished' };
    }
    if (portalStep === 1) return application(session, logs, automation);
    return { phase: 'blocked', activity: 'step_not_automated' };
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
    if (err instanceof PortalUnavailableError) {
      if (failures + 1 >= MAX_UNAVAILABLE_FAILURES) {
        return {
          phase: 'blocked',
          activity: 'portal_unreachable',
          message: err.message,
          hint: 'portal_down',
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
      const meaning = meaningOf(err.message);
      return {
        phase: 'blocked',
        activity: 'portal_error',
        message: err.message,
        hint: meaning.kind === 'needs_organization' ? meaning.hint : 'support',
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
