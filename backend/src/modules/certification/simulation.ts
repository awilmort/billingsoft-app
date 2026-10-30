import {
  CONSUMER_INVOICE_THRESHOLD,
  NOTE_TYPES,
  SIMULATION_REQUIREMENTS,
  type ApiDocumentRequest,
  type DocumentStatus,
  type EcfType,
  type NoteType,
  type SimulationProgress,
  type SimulationRequirementId,
} from '@billingsoft/shared';
import Big from 'big.js';
import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Invoicing } from '../documents/invoicing.service';
import { EcfDocument } from '../documents/ecfDocument.model';
import { issuedBuyer, issuedContent } from '../documents/issuedContent';
import { computeTotals } from '../ecf/totals';
import type { Transmission } from '../transmission/transmission.service';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import { Certification, SetDocument } from './certification.model';
import { messagesOf } from './setSubmission';

/**
 * Stage 4 of the certification wizard, the simulation, generated one step at a time like the test
 * sets (setSubmission.ts): each call issues the next document a kind still needs, or, with nothing
 * to issue, asks DGII for the verdict of one it is validating. The documents are ordinary ones,
 * issued and sent like any other (invoicing.service.ts), so what the Organization issues itself
 * from "Comprobantes" counts the same.
 *
 * Their content is DGII's own: each kind is issued with the buyer and lines of a document of its
 * type in DGII's data set (stage 2), which DGII accepted, today and with the Organization's next
 * e-NCF. The notes (33, 34) modify one of the Organization's accepted invoices (31).
 *
 * A kind DGII rejects stops (issuing it again would most likely be rejected again) until the
 * Organization asks to retry, which tries each rejected kind once more.
 */

const ACCEPTED_STATUSES: DocumentStatus[] = ['accepted', 'conditionally_accepted'];

/** What a note says it changes, by type. */
const NOTE_REASONS: Record<NoteType, string> = {
  '33': 'Cargo adicional sobre lo facturado',
  '34': 'Descuento sobre lo facturado',
};

/** The invoice the notes modify. */
const NOTE_ORIGINAL_TYPE = '31' satisfies EcfType;

const isNote = (id: SimulationRequirementId): id is NoteType =>
  (NOTE_TYPES as readonly string[]).includes(id);

/** The requirement of stage 4 a document counts for. */
function requirementOf(type: string, isSummary: boolean): SimulationRequirementId {
  if (type === '32') return isSummary ? '32_summary' : '32_large';
  return type as SimulationRequirementId;
}

/** What the Organization's documents at `certecf` say of one requirement. */
interface RequirementFacts {
  id: SimulationRequirementId;
  required: number;
  accepted: number;
  inProcess: number;
  /** Every document of the kind, whatever DGII made of it: which template the next one uses. */
  issued: number;
  latestAccepted?: Types.ObjectId;
  /** The latest document of the kind, when DGII rejected it, and whether the Organization retries it. */
  rejected?: { documentId: Types.ObjectId; retried: boolean };
}

type Requirement = RequirementFacts & {
  status: SimulationProgress['requirements'][number]['status'];
  /** The next document may be issued of it now. */
  issuable: boolean;
};

/**
 * Where each requirement stands. A kind whose latest document DGII rejected is not issued again
 * unless the Organization retries it; a note needs an accepted invoice to modify.
 */
function requirementsOf(facts: RequirementFacts[]): Requirement[] {
  const originalAccepted = facts.some(
    ({ id, accepted }) => id === NOTE_ORIGINAL_TYPE && accepted > 0,
  );
  return facts.map((requirement) => {
    const { id, required, accepted, inProcess, rejected } = requirement;
    const stopped = !!rejected && !rejected.retried;
    const status =
      accepted >= required
        ? 'complete'
        : inProcess > 0
          ? 'in_process'
          : stopped
            ? 'rejected'
            : 'pending';
    const issuable =
      !stopped && accepted + inProcess < required && (!isNote(id) || originalAccepted);
    return { ...requirement, status, issuable };
  });
}

/** Where generating the simulation stands as a whole. */
function phaseOf(requirements: Requirement[]): SimulationProgress['phase'] {
  if (requirements.every(({ status }) => status === 'complete')) return 'complete';
  if (requirements.some(({ issuable }) => issuable)) return 'ready';
  if (requirements.some(({ inProcess }) => inProcess > 0)) return 'waiting';
  return 'blocked';
}

/**
 * How many accepted documents of each kind DGII does not count (the automated certification reads
 * DGII's own count, which drops when DGII restarts the tests after a rejection): those are issued
 * again.
 */
export type NotCounted = Partial<Record<SimulationRequirementId, number>>;

/** A small consumer invoice of the simulation, as DGII's portal asks for it after its summary. */
export interface SimulationInvoice {
  id: Types.ObjectId;
  fileName: string;
  xml: string;
}

export interface SimulationDependencies {
  invoicing: Pick<Invoicing, 'issueApiDocument'>;
  transmission: Pick<Transmission, 'refresh'>;
}

export function createSimulation({ invoicing, transmission }: SimulationDependencies) {
  /** What the Organization's documents at `certecf` say of each requirement. */
  async function facts(notCounted: NotCounted): Promise<RequirementFacts[]> {
    const retried = new Set(
      ((await Certification.findOne())?.retriedRejections ?? []).map((id) => String(id)),
    );
    const documents = await EcfDocument.aggregate<{
      _id: Types.ObjectId;
      documentType: string;
      status: DocumentStatus;
      summary: boolean;
    }>([
      { $match: { environment: 'certecf', status: { $ne: 'annulled' } } },
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $project: {
          documentType: 1,
          status: 1,
          summary: { $gt: [{ $strLenCP: { $ifNull: ['$summaryXml', ''] } }, 0] },
        },
      },
    ]);
    return SIMULATION_REQUIREMENTS.map(({ id, required }) => {
      const own = documents.filter(
        (document) => requirementOf(document.documentType, document.summary) === id,
      );
      const accepted = own.filter(({ status }) => ACCEPTED_STATUSES.includes(status));
      const latest = own.at(-1);
      return {
        id,
        required,
        accepted: Math.max(0, accepted.length - (notCounted[id] ?? 0)),
        inProcess: own.filter(({ status }) => status === 'in_process').length,
        issued: own.length,
        latestAccepted: accepted.at(-1)?._id,
        rejected:
          latest?.status === 'rejected'
            ? { documentId: latest._id, retried: retried.has(String(latest._id)) }
            : undefined,
      };
    });
  }

  /** DGII's reasons for rejecting `documentId`, from its latest submission. */
  async function rejectionMessages(documentId: Types.ObjectId): Promise<string[]> {
    const submission = await DgiiSubmission.findOne({ documentId }).sort({ submittedAt: -1 });
    return messagesOf(
      (submission?.messages ?? []).map(({ code, message }) => ({
        code: code ?? undefined,
        message,
      })),
    );
  }

  async function progressOf(requirements: Requirement[]): Promise<SimulationProgress> {
    return {
      phase: phaseOf(requirements),
      requirements: await Promise.all(
        requirements.map(async ({ id, required, accepted, status, rejected, latestAccepted }) => ({
          id,
          required,
          accepted,
          status,
          messages:
            status === 'rejected' && rejected ? await rejectionMessages(rejected.documentId) : [],
          documentId: latestAccepted && String(latestAccepted),
        })),
      ),
    };
  }

  /** Where the simulation stands. */
  async function progress(notCounted: NotCounted = {}): Promise<SimulationProgress> {
    return progressOf(requirementsOf(await facts(notCounted)));
  }

  /** Retries each kind DGII rejected: its next document is issued once more. */
  async function retryRejected(): Promise<void> {
    const rejected = requirementsOf(await facts({})).flatMap(({ status, rejected }) =>
      status === 'rejected' && rejected ? [rejected.documentId] : [],
    );
    if (rejected.length === 0) return;
    await Certification.updateOne({}, { $addToSet: { retriedRejections: { $each: rejected } } });
  }

  /**
   * The next document of a kind other than a note, from the data set's documents of its type in
   * turn (the `issued`-th).
   */
  async function fromDataSet({ id, issued }: Requirement): Promise<ApiDocumentRequest> {
    if (!(await SetDocument.exists({ set: 'data' }))) {
      throw new AppError(
        409,
        'CONFLICT',
        'La simulación se genera con los datos del set de la DGII: impórtelo primero en las pruebas de datos.',
      );
    }
    const type: EcfType = id === '32_large' || id === '32_summary' ? '32' : id;
    // The small consumer invoices are the data set's `consumer` documents (only their summary was
    // sent). Reissued, a document must still be the kind it is issued for.
    const documents = await SetDocument.find({
      set: 'data',
      kind: id === '32_summary' ? 'consumer' : 'ecf',
      type,
    }).sort({ createdAt: 1, _id: 1 });
    const templates = documents
      .map(({ xml }): ApiDocumentRequest => {
        const { incomeType, lines } = issuedContent(xml);
        return { type, incomeType, payment: { type: 'cash' }, buyer: issuedBuyer(xml), lines };
      })
      .filter(({ lines }) => {
        const isSummary = computeTotals(lines).total.lt(CONSUMER_INVOICE_THRESHOLD);
        return requirementOf(type, isSummary) === id;
      });
    if (templates.length === 0) {
      throw new AppError(
        409,
        'CONFLICT',
        `El set de datos de la DGII no tiene un comprobante tipo ${type} que sirva para la simulación: emítalo desde Comprobantes.`,
      );
    }
    return templates[issued % templates.length]!;
  }

  /**
   * A note on the Organization's latest accepted invoice, crediting or charging a tenth of its first
   * line: small enough that several notes can modify one invoice without crediting more than it has.
   */
  async function note(type: NoteType): Promise<ApiDocumentRequest> {
    const original = await EcfDocument.findOne({
      environment: 'certecf',
      documentType: NOTE_ORIGINAL_TYPE,
      status: { $in: ACCEPTED_STATUSES },
    }).sort({ createdAt: -1, _id: -1 });
    // `requirementsOf` issues a note only once an invoice is accepted.
    if (!original) throw new Error('No accepted invoice for a simulation note to modify');
    const { incomeType, lines } = issuedContent(original.xml);
    const { name, kind, quantity, unitPrice, tax } = lines[0]!;
    return {
      type,
      incomeType,
      payment: { type: 'cash' },
      buyer: original.buyerName
        ? {
            name: original.buyerName,
            rnc: original.buyerRnc ?? undefined,
            foreignId: original.buyerForeignId ?? undefined,
          }
        : undefined,
      lines: [
        {
          name,
          kind,
          quantity: '1',
          unitPrice: new Big(quantity).times(unitPrice).div(10).round(2).toFixed(2),
          tax,
        },
      ],
      reference: {
        ncf: original.encf,
        issuedOn: original.issuedOn,
        modification: 'correctsAmounts',
        reason: NOTE_REASONS[type],
      },
    };
  }

  /** Issues the next document of `requirement` and sends it to DGII. */
  async function issue(requirement: Requirement, actor: string): Promise<void> {
    const request = isNote(requirement.id)
      ? await note(requirement.id)
      : await fromDataSet(requirement);
    let issued;
    try {
      issued = await invoicing.issueApiDocument(request, actor);
    } catch (err) {
      // Which document failed, for the Organization to know what to look at.
      if (!(err instanceof AppError)) throw err;
      throw new AppError(
        err.status,
        err.code,
        `Comprobante tipo ${request.type} de la simulación: ${err.message}`,
        err.fields,
      );
    }
    if (issued.dgiiError) throw new AppError(502, 'DGII_ERROR', issued.dgiiError);
  }

  /**
   * Takes the next step of the simulation as `actor`, and says where it stands: issues the next
   * document a kind needs, or, with none to issue, asks DGII about the document it has waited
   * longest to ask about. `retry`: first, the kinds DGII rejected are retried. Call it again until it
   * is `complete` or `blocked`. Two calls at once may issue one document more than DGII asks for,
   * which only counts twice. Expects the Organization's certification started.
   */
  async function advance(
    retry: boolean,
    actor: string,
    notCounted: NotCounted = {},
  ): Promise<SimulationProgress> {
    if (retry) await retryRejected();
    const requirements = requirementsOf(await facts(notCounted));
    const next = requirements.find(({ issuable }) => issuable);
    if (next) {
      await issue(next, actor);
    } else {
      const waiting = await DgiiSubmission.findOne({
        environment: 'certecf',
        status: 'in_process',
        route: 'ecf',
      }).sort({ nextPollAt: 1 });
      if (waiting) await transmission.refresh(waiting.documentId);
    }
    return progress(notCounted);
  }

  /**
   * The full e-CFs of the consumer invoices DGII accepted the summary of that the portal still has
   * to be given, in the order issued: the latest, as many as the simulation asks for.
   */
  async function pendingConsumerInvoices(): Promise<SimulationInvoice[]> {
    const uploaded = (await Certification.findOne())?.uploadedSimulationInvoices ?? [];
    const { required } = SIMULATION_REQUIREMENTS.find(({ id }) => id === '32_summary')!;
    const invoices = await EcfDocument.find({
      environment: 'certecf',
      status: { $in: ACCEPTED_STATUSES },
      summaryXml: { $type: 'string', $ne: '' },
    })
      .sort({ createdAt: 1, _id: 1 })
      .select('fileName xml');
    return invoices
      .map(({ _id, fileName, xml }) => ({ id: _id, fileName, xml }))
      .slice(-required)
      .filter(({ id }) => !uploaded.some((done) => done.equals(id)));
  }

  async function consumerInvoiceUploaded(id: Types.ObjectId): Promise<void> {
    await Certification.updateOne({}, { $addToSet: { uploadedSimulationInvoices: id } });
  }

  return { progress, advance, pendingConsumerInvoices, consumerInvoiceUploaded };
}

export type Simulation = ReturnType<typeof createSimulation>;
