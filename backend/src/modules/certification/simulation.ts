import {
  NOTE_TYPES,
  SIMULATION_REQUIREMENTS,
  type ApiDocumentRequest,
  type DocumentStatus,
  type EcfType,
  type IncomeType,
  type NoteType,
  type SimulationProgress,
  type SimulationRequirementId,
} from '@billingsoft/shared';
import Big from 'big.js';
import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Invoicing } from '../documents/invoicing.service';
import { renderDocumentPdf } from '../documents/documentPdf';
import { EcfDocument } from '../documents/ecfDocument.model';
import { issuedContent } from '../documents/issuedContent';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import type { Transmission } from '../transmission/transmission.service';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import { Certification } from './certification.model';
import { messagesOf } from './setSubmission';

/**
 * Stage 4 of the certification wizard, the simulation, generated one step at a time like the test
 * sets (setSubmission.ts): each call issues the next document a kind still needs, or, with nothing
 * to issue, asks DGII for the verdict of one it is validating. The documents are ordinary ones,
 * issued and sent like any other (invoicing.service.ts), so what the Organization issues itself
 * from "Comprobantes" counts the same.
 *
 * Their content is a sample sale of the Organization's, one for each kind (`SAMPLES`), dated today
 * and with the Organization's next e-NCF; DGII asks for documents that show the system can issue
 * and send each type, not for particular ones. The notes (33, 34) modify one of the Organization's
 * accepted invoices (31).
 *
 * DGII restarts the tests whenever it rejects a document: what it had accepted before no longer
 * counts, so neither does it here (`facts`). A kind DGII rejects stops (issuing it again would
 * most likely be rejected again) until the Organization asks to retry, which tries each rejected
 * kind once more.
 */

const ACCEPTED_STATUSES: DocumentStatus[] = ['accepted', 'conditionally_accepted'];

/** Who a sample document is sold to. */
type SampleBuyer = 'issuer' | 'foreignWithId' | 'none';

interface Sample {
  type: EcfType;
  buyer: SampleBuyer;
  incomeType?: IncomeType;
  lines: ApiDocumentRequest['lines'];
}

/** The sale each kind that is not a note is issued with: what its type's rules (ecfTypes.ts) ask for. */
const SAMPLES: Record<Exclude<SimulationRequirementId, NoteType>, Sample> = {
  '31': {
    type: '31',
    buyer: 'issuer',
    incomeType: '01',
    lines: [
      {
        name: 'Servicio de consultoría',
        kind: 'service',
        quantity: '1',
        unitPrice: '2500',
        tax: 'itbis18',
      },
    ],
  },
  // From DOP 250,000 a consumer invoice names its buyer; below it, it is anonymous and only its
  // summary is sent to DGII.
  '32_large': {
    type: '32',
    buyer: 'issuer',
    incomeType: '01',
    lines: [
      {
        name: 'Equipos de oficina',
        kind: 'good',
        quantity: '1',
        unitPrice: '300000',
        tax: 'itbis18',
      },
    ],
  },
  '32_summary': {
    type: '32',
    buyer: 'none',
    incomeType: '01',
    lines: [
      {
        name: 'Suscripción mensual',
        kind: 'service',
        quantity: '1',
        unitPrice: '1500',
        tax: 'itbis18',
      },
    ],
  },
  '41': {
    type: '41',
    buyer: 'issuer',
    lines: [
      {
        name: 'Servicio de jardinería',
        kind: 'service',
        quantity: '1',
        unitPrice: '5000',
        tax: 'itbis18',
        withholding: { itbis: '900', isr: '500' },
      },
    ],
  },
  '43': {
    type: '43',
    buyer: 'none',
    lines: [{ name: 'Peaje', kind: 'service', quantity: '2', unitPrice: '100', tax: 'exempt' }],
  },
  '44': {
    type: '44',
    buyer: 'issuer',
    incomeType: '01',
    lines: [
      {
        name: 'Suscripción anual',
        kind: 'service',
        quantity: '1',
        unitPrice: '30000',
        tax: 'exempt',
      },
    ],
  },
  '45': {
    type: '45',
    buyer: 'issuer',
    incomeType: '01',
    lines: [
      {
        name: 'Servicio de consultoría',
        kind: 'service',
        quantity: '1',
        unitPrice: '2500',
        tax: 'itbis18',
      },
    ],
  },
  '46': {
    type: '46',
    buyer: 'issuer',
    incomeType: '01',
    lines: [
      { name: 'Cacao en grano', kind: 'good', quantity: '100', unitPrice: '250', tax: 'itbis0' },
    ],
  },
  '47': {
    type: '47',
    buyer: 'foreignWithId',
    lines: [
      {
        name: 'Licencia de software',
        kind: 'service',
        quantity: '1',
        unitPrice: '10000',
        tax: 'exempt',
        withholding: { isr: '2700' },
      },
    ],
  },
};

const FOREIGN_BUYER_WITH_ID = { name: 'Example Software Inc.', foreignId: 'US-123456789' };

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

/** A small consumer invoice of the simulation, as DGII's portal asks for it after its summary. */
export interface SimulationInvoice {
  id: Types.ObjectId;
  fileName: string;
  xml: string;
}

/** The printed representation (PDF) of the document of a kind that DGII's portal asks for at step 5. */
export interface PrintedRepresentation {
  id: SimulationRequirementId;
  fileName: string;
  pdf: Buffer;
}

export interface SimulationDependencies {
  invoicing: Pick<Invoicing, 'issueApiDocument'>;
  transmission: Pick<Transmission, 'refresh'>;
}

export function createSimulation({ invoicing, transmission }: SimulationDependencies) {
  /** What the Organization's documents at `certecf` say of each requirement. */
  async function facts(): Promise<RequirementFacts[]> {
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
    // DGII restarts the tests when it rejects a document: only what was issued after the latest
    // rejection counts as accepted.
    const counted = documents.slice(
      documents.findLastIndex(({ status }) => status === 'rejected') + 1,
    );
    const kindOf = (list: typeof documents, id: SimulationRequirementId) =>
      list.filter((document) => requirementOf(document.documentType, document.summary) === id);
    return SIMULATION_REQUIREMENTS.map(({ id, required }) => {
      const own = kindOf(documents, id);
      const accepted = kindOf(counted, id).filter(({ status }) =>
        ACCEPTED_STATUSES.includes(status),
      );
      const latest = own.at(-1);
      return {
        id,
        required,
        accepted: accepted.length,
        inProcess: own.filter(({ status }) => status === 'in_process').length,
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
  async function progress(): Promise<SimulationProgress> {
    return progressOf(requirementsOf(await facts()));
  }

  /** Retries each kind DGII rejected: its next document is issued once more. */
  async function retryRejected(): Promise<void> {
    const rejected = requirementsOf(await facts()).flatMap(({ status, rejected }) =>
      status === 'rejected' && rejected ? [rejected.documentId] : [],
    );
    if (rejected.length === 0) return;
    await Certification.updateOne({}, { $addToSet: { retriedRejections: { $each: rejected } } });
  }

  /**
   * The sale a kind other than a note is issued with. The Organization is its own buyer wherever
   * DGII wants the buyer's RNC (it does on 46 too, though the format does not say so): it is a
   * taxpayer DGII knows.
   */
  async function sale(id: keyof typeof SAMPLES): Promise<ApiDocumentRequest> {
    const organization = await Organization.findById(
      currentOrganizationId('Issuing a simulation document'),
    ).select('rnc razonSocial');
    if (!organization) throw new Error('The Organization of the simulation was not found');
    const { type, buyer, incomeType, lines } = SAMPLES[id];
    const buyers = {
      issuer: { name: organization.razonSocial, rnc: organization.rnc },
      foreignWithId: FOREIGN_BUYER_WITH_ID,
      none: undefined,
    };
    return { type, incomeType, payment: { type: 'cash' }, buyer: buyers[buyer], lines };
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
      : await sale(requirement.id);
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
  async function advance(retry: boolean, actor: string): Promise<SimulationProgress> {
    if (retry) await retryRejected();
    const requirements = requirementsOf(await facts());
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
    return progress();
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

  /**
   * The printed representations DGII asks for after the simulation (step 5): one for each kind, of
   * the latest document it accepted, since DGII wants them for the e-CFs of the simulation.
   */
  async function printedRepresentations(): Promise<PrintedRepresentation[]> {
    const requirements = requirementsOf(await facts());
    return Promise.all(
      requirements.map(async ({ id, latestAccepted }) => {
        const document = latestAccepted && (await EcfDocument.findById(latestAccepted));
        if (!document) {
          throw new AppError(
            409,
            'CONFLICT',
            'La simulación todavía no tiene un comprobante aceptado de cada tipo.',
          );
        }
        return {
          id,
          fileName: document.fileName.replace(/\.xml$/, '.pdf'),
          pdf: await renderDocumentPdf(document),
        };
      }),
    );
  }

  return {
    progress,
    advance,
    pendingConsumerInvoices,
    consumerInvoiceUploaded,
    printedRepresentations,
  };
}

export type Simulation = ReturnType<typeof createSimulation>;
