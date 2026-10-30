import {
  CERTIFICATION_CONFIRMATIONS,
  CERTIFICATION_SOFTWARE,
  CERTIFICATION_STAGES,
  DGII_PEER_URLS,
  ECF_TYPES,
  PORTAL_STEP_COUNT,
  ECF_TYPE_RULES,
  type AutomationProgress,
  type CertificationMode,
  type CertificationSet,
  type CertificationStage,
  type CertificationState,
  type ConfirmationKey,
  type DgiiEnvironment,
  type SetProgress,
  type SignedFileResponse,
  type SimulationProgress,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { SecretBox } from '../../lib/secretBox';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import { SigningRefusedError, type CertificateCustody } from '../certificates/certificateCustody';
import { DgiiRequestError } from '../dgii/http';
import { signXml, XmlSigningError } from '../dgii/xmlSignature';
import type { EcfSigning } from '../ecf/ecfSigning';
import { buildRfce, securityCode } from '../ecf/rfce';
import { currentEnvironment } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import type { Sequences } from '../sequences/sequences.service';
import { Certification, SetDocument } from './certification.model';
import {
  SetImportError,
  summaryDifferences,
  summaryRows,
  unsignedApprovals,
  unsignedEcfs,
} from './dataSets';
import { nextAction, perform, phaseOf, type SetClient, type SetItem } from './setSubmission';
import type { Simulation } from './simulation';
import { PortalAuthError, PortalError, type PortalClient } from './portalClient';
import { readWorkbook } from './workbook';

/**
 * The e-CF issuer certification wizard's backend (BILLINGSOFT_ARCHITECTURE.md §3.5): starts an
 * Organization's certification at DGII's `certecf` environment, signs the files DGII's portal
 * generates, builds and sends its two test data sets, generates its simulation (simulation.ts),
 * and reads where everything stands. What
 * only the Organization can do in DGII's portal it confirms (`confirm`); what BillingSoft can see
 * (its documents, the sets) is never asked of it.
 */

/**
 * Where the numbers BillingSoft authorizes itself for the simulation start: DGII's data set uses
 * the lowest e-NCFs of each type (up to 34), and DGII does not let a rejected one's number be
 * reused, so the simulation starts well past them. DGII's ranges end at 10,000,000, and the ones
 * that expire do so on a 31 December, which for these is `SIMULATION_EXPIRY_YEARS` years ahead.
 */
const SIMULATION_RANGE = { start: 1_000, end: 10_000_000 } as const;
const SIMULATION_EXPIRY_YEARS = 2;

/** How long the automation leaves an uploaded application alone before it uploads it again. */
const APPLICATION_RETRY_AFTER_MS = 5 * 60_000;

export interface CertificationDependencies {
  ecfSigning: Pick<EcfSigning, 'signGenerated' | 'signRfce'>;
  custody: Pick<CertificateCustody, 'sign'>;
  /** DGII's services of an environment: the sets are sent to `certecf`. */
  clients: (environment: DgiiEnvironment) => SetClient;
  sequences: Pick<Sequences, 'list' | 'record'>;
  simulation: Simulation;
  /** DGII's certification portal, which the automated mode signs in to. */
  portal: PortalClient;
  /** Seals the portal password for storage. */
  secrets: SecretBox;
  /** BillingSoft's own RNC, which DGII's application form asks for as the software's provider. */
  providerRnc?: string;
  logger: Logger;
  now: () => Date;
}

const conflict = (message: string) => new AppError(409, 'CONFLICT', message);

/** The errors the wizard's operations can end in, as the API answers them. */
function toAppError(err: unknown): unknown {
  if (err instanceof SetImportError || err instanceof XmlSigningError) {
    return new AppError(400, 'VALIDATION_ERROR', err.message);
  }
  if (err instanceof SigningRefusedError) {
    return conflict('La organización no tiene un certificado vigente con el que firmar.');
  }
  if (err instanceof DgiiRequestError) {
    return new AppError(502, 'DGII_ERROR', `La DGII no aceptó el envío: ${err.dgiiMessage}`);
  }
  if (err instanceof TypeError) {
    return new AppError(502, 'DGII_ERROR', 'No se pudo conectar con la DGII. Intente de nuevo.');
  }
  return err;
}

const toItem = (document: {
  key: string;
  kind: SetItem['kind'];
  type: string;
  fileName: string;
  xml: string;
  status: SetItem['status'];
  trackId?: string | null;
  messages: string[];
}): SetItem => ({
  key: document.key,
  kind: document.kind,
  type: document.type,
  fileName: document.fileName,
  xml: document.xml,
  status: document.status,
  trackId: document.trackId,
  messages: document.messages,
});

const progressOf = (items: SetItem[]): SetProgress => ({
  phase: phaseOf(items),
  documents: items.map(({ key, kind, type, status, messages }) => ({
    key,
    kind,
    type,
    status,
    messages,
  })),
});

export function createCertification({
  ecfSigning,
  custody,
  clients,
  sequences,
  simulation,
  portal,
  secrets,
  providerRnc,
  logger,
  now,
}: CertificationDependencies) {
  const organizationId = (what: string) => currentOrganizationId(what);

  async function organization() {
    const found = await Organization.findById(organizationId('Certification'));
    if (!found) throw new Error('Organization not found');
    return found;
  }

  async function requireStarted() {
    const certification = await Certification.findOne();
    if (!certification) throw conflict('Inicie primero el proceso de certificación.');
    return certification;
  }

  const setItems = async (set: CertificationSet) =>
    (await SetDocument.find({ set }).sort({ createdAt: 1, _id: 1 })).map(toItem);

  /** The numbers the simulation (stage 4) issues from, for each type that has none yet. */
  async function recordSimulationRanges() {
    const usable = new Set(
      (await sequences.list()).filter((range) => range.usable).map((r) => r.sequence.documentType),
    );
    const expiresOn = `${now().getUTCFullYear() + SIMULATION_EXPIRY_YEARS}-12-31`;
    for (const documentType of ECF_TYPES.filter((type) => !usable.has(type))) {
      await sequences.record({
        documentType,
        rangeStart: SIMULATION_RANGE.start,
        rangeEnd: SIMULATION_RANGE.end,
        expiresOn: ECF_TYPE_RULES[documentType].sequenceExpires ? expiresOn : undefined,
      });
    }
  }

  /** Whether each stage is done, from the Organization's own records and confirmations. */
  function stageDone(
    stage: CertificationStage,
    facts: {
      certificateReady: boolean;
      confirmed: (key: ConfirmationKey) => boolean;
      marked: boolean;
      dataComplete: boolean;
      approvalsComplete: boolean;
      simulationComplete: boolean;
    },
  ): boolean {
    if (facts.marked) return true;
    const confirmations = (Object.keys(CERTIFICATION_CONFIRMATIONS) as ConfirmationKey[]).filter(
      (key) => CERTIFICATION_CONFIRMATIONS[key] === stage,
    );
    const confirmed = confirmations.every(facts.confirmed);
    switch (stage) {
      case 'requirements':
        return facts.certificateReady && confirmed;
      case 'data_tests':
        return facts.dataComplete && confirmed;
      case 'approval_tests':
        return facts.approvalsComplete;
      case 'simulation':
        return facts.simulationComplete;
      default:
        return confirmed;
    }
  }

  /** Where the Organization's certification stands. */
  async function state(): Promise<CertificationState> {
    const [found, certification, certificate, dataItems, approvalItems] = await Promise.all([
      organization(),
      Certification.findOne(),
      Certificate.findOne({ status: 'active' }),
      setItems('data'),
      setItems('approvals'),
    ]);
    const simulated = await simulation.progress();
    const certificateReady =
      !!certificate && ['valid', 'expiring'].includes(certificateState(certificate, now()));
    const done = new Set(certification?.confirmations.map(({ key }) => key));
    const marked = new Set(certification?.completedStages.map(({ stage }) => stage));
    const factsFor = (stage: CertificationStage) => ({
      certificateReady,
      confirmed: (key: ConfirmationKey) => done.has(key),
      marked: marked.has(stage),
      dataComplete: dataItems.length > 0 && phaseOf(dataItems) === 'complete',
      approvalsComplete: approvalItems.length > 0 && phaseOf(approvalItems) === 'complete',
      simulationComplete: simulated.phase === 'complete',
    });
    let currentFound = false;
    const stages = CERTIFICATION_STAGES.map((stage) => {
      const isDone = stageDone(stage, factsFor(stage));
      const status: CertificationState['stages'][number]['status'] = isDone
        ? 'done'
        : currentFound
          ? 'upcoming'
          : 'current';
      if (!isDone) currentFound = true;
      return {
        stage,
        status,
        markedComplete: marked.has(stage),
        confirmations: (Object.keys(CERTIFICATION_CONFIRMATIONS) as ConfirmationKey[])
          .filter((key) => CERTIFICATION_CONFIRMATIONS[key] === stage)
          .map((key) => ({ key, done: done.has(key) })),
      };
    });
    return {
      started: !!certification,
      environment: found.ambiente,
      mode: certification?.mode ?? 'guided',
      hasPortalPassword: !!(await Certification.exists({ portalPassword: { $exists: true } })),
      certificateReady,
      stages,
      dataSet: dataItems.length > 0 ? progressOf(dataItems) : undefined,
      approvalSet: approvalItems.length > 0 ? progressOf(approvalItems) : undefined,
      simulation: simulated,
      forms: {
        softwareName: CERTIFICATION_SOFTWARE.name,
        softwareVersion: CERTIFICATION_SOFTWARE.version,
        receptionUrl: DGII_PEER_URLS.reception,
        approvalUrl: DGII_PEER_URLS.approval,
        providerRnc,
      },
    };
  }

  /**
   * Starts the Organization's certification: its documents go to DGII's `certecf` from now on, with
   * numbers to issue the simulation from. Starting again changes nothing.
   */
  async function start(mode: CertificationMode): Promise<void> {
    const id = organizationId('Starting the certification');
    if (await Certification.exists({})) return;
    try {
      await Certification.create({ _id: id, startedAt: now(), mode, confirmations: [] });
    } catch (err) {
      // Started by another request an instant ago: the same thing was asked twice.
      if ((err as { code?: number }).code === 11000) return;
      throw err;
    }
    await Organization.updateOne({ _id: id }, { ambiente: 'certecf' });
    await recordSimulationRanges();
    logger.info({ organizationId: String(id) }, 'e-CF issuer certification started');
  }

  /**
   * Changes how the Organization completes the process. Nothing already done is lost: both ways
   * continue from the same records, and the portal itself says where the certification stands.
   */
  async function setMode(mode: CertificationMode): Promise<void> {
    const certification = await requireStarted();
    certification.mode = mode;
    await certification.save();
  }

  /** Keeps the password of the Organization's DGII certification portal account, sealed. */
  async function savePortalPassword(password: string): Promise<void> {
    const certification = await requireStarted();
    certification.portalPassword = secrets.encrypt(password);
    await certification.save();
  }

  /** Records that the Organization did (or no longer did) `key` in DGII's portal. */
  async function confirm(key: ConfirmationKey, done: boolean, userId: Types.ObjectId) {
    const certification = await requireStarted();
    const others = certification.confirmations.filter((confirmation) => confirmation.key !== key);
    certification.set(
      'confirmations',
      done ? [...others, { key, confirmedAt: now(), confirmedBy: userId }] : others,
    );
    await certification.save();
  }

  /**
   * Records that the Organization completed `stage` (or takes it back): the way on for a stage it
   * did in DGII's portal, or before it used the wizard, when BillingSoft cannot see that it did.
   */
  async function markStage(stage: CertificationStage, done: boolean, userId: Types.ObjectId) {
    const certification = await requireStarted();
    const others = certification.completedStages.filter((marked) => marked.stage !== stage);
    certification.set(
      'completedStages',
      done ? [...others, { stage, completedAt: now(), completedBy: userId }] : others,
    );
    await certification.save();
  }

  /** Signs a file DGII's portal generated, if it is the Organization's own. */
  async function signFile(
    kind: 'application' | 'declaration',
    xml: string,
    actor: string,
  ): Promise<SignedFileResponse> {
    const found = await organization();
    if (/<Signature[\s>]/.test(xml)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'El archivo ya está firmado.');
    }
    const statesRnc =
      kind === 'application'
        ? xml.includes(`<RNCContribuyente>${found.rnc}</RNCContribuyente>`)
        : new RegExp(`>\\s*${found.rnc}\\s*<`).test(xml);
    if (!statesRnc) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El archivo no es de la organización (RNC ${found.rnc}): descárguelo del portal de la DGII con su usuario.`,
      );
    }
    const documentRef = kind === 'application' ? 'postulacion' : 'declaracion-jurada';
    try {
      const signed = await signXml(xml, (digest) =>
        custody.sign({ organizationId: found._id, digest, documentRef, actor }),
      );
      return { fileName: `${documentRef}-firmada.xml`, xml: signed };
    } catch (err) {
      throw toAppError(err);
    }
  }

  /** Reads the workbook, or says the file is not one. */
  function sheetsOf(xlsxBase64: string) {
    try {
      return readWorkbook(Buffer.from(xlsxBase64, 'base64'));
    } catch {
      throw new SetImportError('El archivo no es un Excel (.xlsx) válido.');
    }
  }

  /** The documents of the data set, signed: its e-CFs, and the summary of each small consumer invoice. */
  async function signedDataSet(xlsx: string, actor: string) {
    const found = await organization();
    const sheets = sheetsOf(xlsx);
    const ecfs = unsignedEcfs(sheets, found.rnc, now());
    const summaries = summaryRows(sheets);
    const summarized = new Set(summaries.map((row) => row.ENCF));
    const unknown = summaries.find((row) => !ecfs.some((ecf) => ecf.encf === row.ENCF));
    if (unknown) {
      throw new SetImportError(`El resumen ${unknown.ENCF} no corresponde a ningún e-CF del set.`);
    }

    const signed = new Map<string, { fileName: string; xml: string }>();
    const documents = [];
    for (const ecf of ecfs) {
      const document = await ecfSigning.signGenerated({
        organizationId: found._id,
        ecf: { fileName: ecf.fileName, xml: ecf.xml },
        actor,
      });
      signed.set(ecf.encf, document);
      documents.push({
        key: ecf.encf,
        kind: summarized.has(ecf.encf) ? ('consumer' as const) : ('ecf' as const),
        type: ecf.type,
        ...document,
      });
    }
    for (const row of summaries) {
      const ecf = signed.get(row.ENCF!)!;
      const differences = summaryDifferences(row, buildRfce(ecf.xml).xml, securityCode(ecf.xml));
      if (differences.length > 0) {
        throw new SetImportError(
          `El resumen ${row.ENCF} no coincide con el de la DGII: ${differences.join('; ')}.`,
        );
      }
      const summary = await ecfSigning.signRfce({
        organizationId: found._id,
        signedEcf: ecf,
        actor,
      });
      documents.push({ key: row.ENCF!, kind: 'rfce' as const, type: '32', ...summary });
    }
    return documents;
  }

  /** The approvals of the approvals set, signed. */
  async function signedApprovals(xlsx: string, actor: string) {
    const found = await organization();
    const approvals = unsignedApprovals(sheetsOf(xlsx));
    const repeated = approvals.find(
      (approval, index) => approvals.findIndex((other) => other.encf === approval.encf) !== index,
    );
    if (repeated) {
      throw new SetImportError(`El set tiene dos aprobaciones del e-CF ${repeated.encf}.`);
    }
    const documents = [];
    for (const approval of approvals) {
      const xml = await signXml(approval.xml, (digest) =>
        custody.sign({
          organizationId: found._id,
          digest,
          documentRef: `ACECF ${approval.encf}`,
          actor,
        }),
      );
      documents.push({
        key: approval.encf,
        kind: 'acecf' as const,
        type: approval.type,
        fileName: `${found.rnc}${approval.encf}.xml`,
        xml,
      });
    }
    return documents;
  }

  /**
   * Replaces the Organization's `set` with the one in `xlsx` (DGII's Excel, as base64): builds every
   * document, signs it and keeps it, ready to send. Refused while the set in place is being sent;
   * one nothing was sent from, or that DGII rejected, is replaced.
   */
  async function importSet(
    set: CertificationSet,
    xlsx: string,
    actor: string,
  ): Promise<SetProgress> {
    await requireStarted();
    const existing = await setItems(set);
    if (existing.length > 0 && !['ready', 'blocked'].includes(phaseOf(existing))) {
      throw conflict(
        'Ya hay un set en curso: termínelo, o espere a que la DGII lo rechace para empezar con uno nuevo.',
      );
    }
    let documents;
    try {
      documents =
        set === 'data' ? await signedDataSet(xlsx, actor) : await signedApprovals(xlsx, actor);
    } catch (err) {
      throw toAppError(err);
    }
    await SetDocument.deleteMany({ set });
    await SetDocument.insertMany(documents.map((document) => ({ ...document, set })));
    return progressOf(await setItems(set));
  }

  /**
   * Takes the next step of sending `set` to DGII (polls the document it is validating, or sends
   * the next), and says where the set stands. Call it again until the set is `complete` or `blocked`.
   */
  async function advance(set: CertificationSet): Promise<SetProgress> {
    await requireStarted();
    if ((await currentEnvironment()) !== 'certecf') {
      throw conflict('Las pruebas se envían al ambiente de certificación de la DGII.');
    }
    const items = await setItems(set);
    if (items.length === 0) throw conflict('Importe primero el set de datos de la DGII.');

    const action = nextAction(items);
    if (action.do === 'idle') return progressOf(items);
    const { key, kind } = action.item;

    if (action.do === 'submit') {
      // Claimed first, so two calls at once cannot send one document twice.
      const claimed = await SetDocument.findOneAndUpdate(
        { set, key, kind, status: 'ready' },
        { $set: { status: 'in_process' } },
      );
      if (!claimed) return progressOf(await setItems(set));
    }
    try {
      const update = await perform(clients('certecf'), action);
      await SetDocument.updateOne(
        { set, key, kind },
        { $set: { status: update.status, messages: update.messages, trackId: update.trackId } },
      );
    } catch (err) {
      if (action.do === 'submit') {
        await SetDocument.updateOne({ set, key, kind, status: 'in_process' }, { status: 'ready' });
      }
      throw toAppError(err);
    }
    return progressOf(await setItems(set));
  }

  /**
   * Takes the next step of generating the simulation (stage 4) as `actor`, and says where it
   * stands. `retry`: the kinds DGII rejected are tried again. Call it again until it is `complete`
   * or `blocked`.
   */
  async function advanceSimulation(retry: boolean, actor: string): Promise<SimulationProgress> {
    await requireStarted();
    if ((await currentEnvironment()) !== 'certecf') {
      throw conflict('La simulación se envía al ambiente de certificación de la DGII.');
    }
    try {
      return await simulation.advance(retry, actor);
    } catch (err) {
      throw toAppError(err);
    }
  }

  /**
   * Takes the next step of the automated certification: signs in to DGII's certification portal as
   * the Organization, reads the step it is at and does what BillingSoft can there. Call it again
   * while the answer is `working`; `waiting` is DGII's turn, `blocked` and `needs_password` need the
   * Organization (the answer's `message` says what).
   */
  async function advanceAutomation(actor: string): Promise<AutomationProgress> {
    const certification = await Certification.findOne().select('+portalPassword');
    if (!certification) throw conflict('Inicie primero el proceso de certificación.');
    if (certification.mode !== 'automated') {
      throw conflict('La certificación automática no está activada.');
    }
    if ((await currentEnvironment()) !== 'certecf') {
      throw conflict('La certificación se hace en el ambiente de certificación de la DGII.');
    }
    if (!certification.portalPassword) return { phase: 'needs_password' };

    const found = await organization();
    try {
      const session = await portal.signIn(found.rnc, secrets.decrypt(certification.portalPassword));
      const portalStep = await session.currentStep();

      if (portalStep === PORTAL_STEP_COUNT) {
        // Nothing more to do in the portal: the password is not kept longer than it is needed.
        await Certification.updateOne({}, { $unset: { portalPassword: '' } });
        return { phase: 'complete', portalStep };
      }
      if (portalStep > 1) {
        return {
          phase: 'blocked',
          portalStep,
          message: `BillingSoft todavía no automatiza el paso ${portalStep} del portal. Cambie a la guía paso a paso para continuar desde aquí.`,
        };
      }

      const sentAt = certification.applicationSubmittedAt;
      if (sentAt && now().getTime() - sentAt.getTime() < APPLICATION_RETRY_AFTER_MS) {
        return {
          phase: 'waiting',
          portalStep,
          message: 'La postulación firmada fue enviada: esperando a que la DGII la procese.',
        };
      }
      const exported = await session.exportApplication({
        name: CERTIFICATION_SOFTWARE.name,
        version: CERTIFICATION_SOFTWARE.version,
        receptionUrl: DGII_PEER_URLS.reception,
        approvalUrl: DGII_PEER_URLS.approval,
        provider: { rnc: providerRnc ?? '' },
      });
      const signed = await signFile('application', exported, actor);
      await session.submitApplication(signed.xml);
      certification.applicationSubmittedAt = now();
      await certification.save();
      return {
        phase: 'working',
        portalStep,
        message: 'La postulación fue firmada y enviada a la DGII.',
      };
    } catch (err) {
      if (err instanceof PortalAuthError) {
        await Certification.updateOne({}, { $unset: { portalPassword: '' } });
        return { phase: 'needs_password', message: err.message };
      }
      if (err instanceof PortalError) {
        return { phase: 'blocked', message: err.message };
      }
      throw toAppError(err);
    }
  }

  /** A signed document of a set, as DGII receives it (a consumer invoice's, to upload in the portal). */
  async function documentFile(set: CertificationSet, key: string, kind: SetItem['kind']) {
    const document = await SetDocument.findOne({ set, key, kind });
    if (!document) throw new AppError(404, 'NOT_FOUND', 'Documento no encontrado.');
    return { fileName: document.fileName, xml: document.xml };
  }

  return {
    state,
    start,
    setMode,
    savePortalPassword,
    advanceAutomation,
    confirm,
    markStage,
    signFile,
    importSet,
    advance,
    advanceSimulation,
    documentFile,
  };
}

export type Certification = ReturnType<typeof createCertification>;
