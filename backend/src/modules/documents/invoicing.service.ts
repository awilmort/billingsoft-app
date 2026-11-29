import {
  ECF_TYPE_RULES,
  formatAmount,
  isModifiable,
  type EcfType,
  type IssueInvoice,
  type IssueNote,
  type UnmodifiableStatus,
} from '@billingsoft/shared';
import type { HydratedDocument, Types } from 'mongoose';
import { dominicanDate } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { SigningRefusedError } from '../certificates/certificateCustody';
import type { ApiDocumentRequest } from '@billingsoft/shared';
import type { Contingencies } from '../contingency/contingency.service';
import { Customer, type CustomerAttributes } from '../customers/customer.model';
import { DgiiRequestError } from '../dgii/http';
import { EcfInvoiceError } from '../ecf/ecfInvoice';
import { computeTotals } from '../ecf/totals';
import { Organization } from '../organizations/organization.model';
import { NoSequenceAvailableError } from '../sequences/sequences.service';
import {
  DocumentNotSubmittableError,
  type Transmission,
} from '../transmission/transmission.service';
import type { EcfDocumentAttributes } from './ecfDocument.model';
import type { DocumentDraft, IssueRequest, Issuing } from './issuing.service';
import { creditableOn } from './references';

/**
 * Issuing from the dashboard (implementation plans 6.1, 8.1): a document of any type, dated today,
 * sent to DGII at once. A new document names one of the Organization's customers as its buyer, as
 * its type admits; a note modifies one of its documents, and names that document's buyer. The
 * issuer's details are the Organization's and the buyer's are copied, so the document keeps them as
 * they were. Whatever DGII does, the document is issued: when it cannot be sent it stays `signed`,
 * to be sent again (`submit`).
 */

const VALIDATION_MESSAGE = 'Revise los datos ingresados.';

/** Why a note cannot modify a document, by the document's status. */
const UNMODIFIABLE: Record<UnmodifiableStatus, string> = {
  signed:
    'Este comprobante todavía no se ha enviado a la DGII: envíelo, o anule su e-NCF, en lugar de emitir una nota.',
  rejected:
    'La DGII rechazó este comprobante: no tiene efecto fiscal que una nota pueda modificar.',
  annulled: 'El e-NCF de este comprobante fue anulado en la DGII.',
};

/** A buyer's identifications, in words. */
const IDENTIFICATIONS = { rnc: 'RNC o cédula', foreignId: 'identificación extranjera' } as const;
const identifications = (ids: readonly (keyof typeof IDENTIFICATIONS)[]) =>
  ids.map((id) => IDENTIFICATIONS[id]).join(', o ');

type StoredDocument = EcfDocumentAttributes & { _id: Types.ObjectId };

export interface IssuedDocument {
  document: StoredDocument;
  /** Why DGII did not take it, when it did not: the document is then `signed`, unsent. */
  dgiiError?: string;
}

export interface InvoicingDependencies {
  issuing: Pick<Issuing, 'issue'>;
  contingencies: Pick<Contingencies, 'markOffline'>;
  transmission: Pick<Transmission, 'submit'>;
  logger: Logger;
  now: () => Date;
}

/** 400 VALIDATION_ERROR naming `field`. */
const invalid = (field: string, message: string) =>
  new AppError(400, 'VALIDATION_ERROR', VALIDATION_MESSAGE, { [field]: message });

/** An issuing failure, in the user's terms. Anything else is a bug, and stays one. */
function issuingError(err: unknown, type: string): unknown {
  if (err instanceof NoSequenceAvailableError) {
    return new AppError(
      409,
      'CONFLICT',
      `No hay secuencias disponibles para el tipo ${type}. Registre en Secuencias un rango autorizado por la DGII.`,
    );
  }
  if (err instanceof SigningRefusedError) {
    return new AppError(
      409,
      'CONFLICT',
      'La organización no tiene un certificado vigente con el que firmar comprobantes.',
    );
  }
  if (err instanceof EcfInvoiceError) {
    return new AppError(
      400,
      'VALIDATION_ERROR',
      'El comprobante no cumple los requisitos de la DGII.',
      Object.fromEntries(err.issues.map((issue) => [issue.path, issue.message])),
    );
  }
  return err;
}

/** Why a submission failed, for the user; `undefined` for a failure that is a bug. */
function submissionError(err: unknown): string | undefined {
  if (err instanceof DgiiRequestError) return `La DGII no aceptó el envío: ${err.dgiiMessage}`;
  if (err instanceof DocumentNotSubmittableError) return undefined;
  return 'No se pudo conectar con la DGII. El comprobante quedó firmado: envíelo de nuevo más tarde.';
}

/** 400 on `customerId`: the document must identify its customer, and this one cannot. */
const unidentifiedBuyer = (ids: readonly (keyof typeof IDENTIFICATIONS)[]) =>
  invalid(
    'customerId',
    `Este comprobante debe identificar al cliente: elija uno con ${identifications(ids)}.`,
  );

/** Whether a document of `type` totalling `total` must name its buyer's identification. */
function mustIdentify(
  rules: (typeof ECF_TYPE_RULES)[EcfType]['buyer'],
  total: ReturnType<typeof computeTotals>['total'],
) {
  return (
    rules.idRequired || (rules.identifiedFrom !== undefined && total.gte(rules.identifiedFrom))
  );
}

/**
 * The buyer a document of `type` totalling `total` names, from `customer`: only what the type admits
 * of it. Throws 400 on `customerId` when the customer cannot be this type's buyer.
 */
function buyerOf(
  customer: HydratedDocument<CustomerAttributes>,
  type: EcfType,
  total: ReturnType<typeof computeTotals>['total'],
): DocumentDraft['buyer'] {
  const rules = ECF_TYPE_RULES[type].buyer;
  if (!customer.isActive) {
    throw invalid('customerId', 'Este cliente está inactivo: reactívelo o elija otro.');
  }
  if (customer.rnc && !rules.ids.includes('rnc')) {
    throw invalid(
      'customerId',
      `Este comprobante no admite clientes con RNC: identifica al cliente con ${identifications(rules.ids)}.`,
    );
  }
  if (customer.foreignId && !rules.ids.includes('foreignId')) {
    throw invalid(
      'customerId',
      `Este comprobante no admite clientes extranjeros: identifica al cliente con ${identifications(rules.ids)}.`,
    );
  }
  if (mustIdentify(rules, total) && !customer.rnc && !customer.foreignId) {
    throw unidentifiedBuyer(rules.ids);
  }
  return {
    rnc: customer.rnc ?? undefined,
    foreignId: customer.foreignId ?? undefined,
    razonSocial: customer.name,
    ...(rules.contact && {
      email: customer.email ?? undefined,
      address: customer.address ?? undefined,
    }),
  };
}

export function createInvoicing({
  issuing,
  contingencies,
  transmission,
  logger,
  now,
}: InvoicingDependencies) {
  /** The current tenant as the issuer, which DGII requires to state its address. */
  async function issuer(): Promise<DocumentDraft['issuer']> {
    const organization = await Organization.findById(currentOrganizationId('Issuing a document'));
    if (!organization?.address) {
      throw new AppError(
        409,
        'CONFLICT',
        'La organización no tiene registrada su dirección, que la DGII exige en cada comprobante.',
      );
    }
    return {
      rnc: organization.rnc,
      razonSocial: organization.razonSocial,
      tradeName: organization.tradeName ?? undefined,
      address: organization.address,
      email: organization.email ?? undefined,
    };
  }

  /** Today, in Dominican time, refusing a due date before it. */
  function issueDate(payment: IssueInvoice['payment']): string {
    const issuedOn = dominicanDate(now());
    if (payment.type === 'credit' && payment.dueOn < issuedOn) {
      throw invalid('payment.dueOn', 'La fecha límite de pago no puede ser anterior a hoy.');
    }
    return issuedOn;
  }

  /**
   * Sends one of the current tenant's signed, unsent documents to DGII. Returns why DGII did not
   * take it, if it did not. Throws `DocumentNotSubmittableError` for any other document.
   */
  async function trySubmit(documentId: Types.ObjectId, actor: string): Promise<string | undefined> {
    try {
      await transmission.submit({ documentId, actor });
      return undefined;
    } catch (err) {
      const message = submissionError(err);
      if (message === undefined) throw err;
      // Not a refusal: DGII could not be reached, so the document is issued in contingency.
      if (!(err instanceof DgiiRequestError)) await contingencies.markOffline(documentId);
      logger.warn(
        { err, organizationId: String(currentOrganizationId('Sending to DGII')), documentId },
        'Document not sent to DGII; it stays signed',
      );
      return message;
    }
  }

  /** Issues `request` for the current tenant, then sends it to DGII. */
  async function issueAndSend(request: IssueRequest): Promise<IssuedDocument> {
    let document;
    try {
      document = await issuing.issue(request);
    } catch (err) {
      throw issuingError(err, request.draft.type);
    }
    return { document, dgiiError: await trySubmit(document._id, request.actor) };
  }

  /** Issues `request` (any type but a note) for the current tenant as `actor`, then sends it. */
  async function issueInvoice(request: IssueInvoice, actor: string): Promise<IssuedDocument> {
    const documentIssuer = await issuer();
    // Tenant-scoped: another Organization's customer is not found, exactly like an unknown one.
    const customer = request.customerId ? await Customer.findById(request.customerId) : null;
    if (request.customerId && !customer) throw invalid('customerId', 'Seleccione un cliente.');
    const { total } = computeTotals(request.lines);
    const rules = ECF_TYPE_RULES[request.type].buyer;
    if (!customer && mustIdentify(rules, total)) throw unidentifiedBuyer(rules.ids);
    const buyer = customer ? buyerOf(customer, request.type, total) : undefined;

    return issueAndSend({
      draft: {
        type: request.type,
        issuedOn: issueDate(request.payment),
        incomeType: request.incomeType,
        payment: request.payment,
        issuer: documentIssuer,
        buyer,
        lines: request.lines,
      },
      actor,
      customerId: customer?._id,
    });
  }

  /**
   * Issues a document an API client described in full (implementation plan 11.1): its buyer given
   * inline, its reference (for notes) naming the document it modifies. Dated today, signed and
   * sent like any other; the engine's rules for the type refuse what does not fit.
   */
  async function issueApiDocument(
    request: ApiDocumentRequest,
    actor: string,
  ): Promise<IssuedDocument> {
    const rules = ECF_TYPE_RULES[request.type];
    const { buyer, reference } = request;
    return issueAndSend({
      draft: {
        type: request.type,
        issuedOn: issueDate(request.payment),
        incomeType: request.incomeType,
        payment: request.payment,
        issuer: await issuer(),
        buyer: buyer && {
          rnc: buyer.rnc,
          foreignId: buyer.foreignId,
          razonSocial: buyer.name,
          ...(rules.buyer.contact && { email: buyer.email, address: buyer.address }),
        },
        lines: request.lines,
        reference,
      },
      actor,
      externalRef: request.externalRef,
    });
  }

  /**
   * Issues the note `request` on `original`, one of the current tenant's documents, as `actor`,
   * then sends it. Its buyer is the original's; a credit note credits at most what is left of it.
   * Throws 409 for a document no note can modify.
   */
  async function issueNote(
    original: StoredDocument,
    request: IssueNote,
    actor: string,
  ): Promise<IssuedDocument> {
    if (!isModifiable(original.status)) {
      throw new AppError(409, 'CONFLICT', UNMODIFIABLE[original.status as UnmodifiableStatus]);
    }
    // Checked again where the note is numbered (references.ts), against a note issued meanwhile.
    if (ECF_TYPE_RULES[request.type].creditNote) {
      const total = computeTotals(request.lines).total;
      const creditable = await creditableOn(original);
      if (total.gt(creditable)) {
        throw invalid(
          'lines',
          `La nota acreditaría DOP ${formatAmount(total.toFixed(2))}, más de lo que queda por acreditar de este comprobante (DOP ${formatAmount(creditable.toFixed(2))}).`,
        );
      }
    }

    return issueAndSend({
      draft: {
        type: request.type,
        issuedOn: issueDate(request.payment),
        incomeType: request.incomeType,
        payment: request.payment,
        issuer: await issuer(),
        buyer: original.buyerName
          ? {
              rnc: original.buyerRnc ?? undefined,
              foreignId: original.buyerForeignId ?? undefined,
              razonSocial: original.buyerName,
            }
          : undefined,
        lines: request.lines,
        reference: {
          ncf: original.encf,
          issuedOn: original.issuedOn,
          modification: request.modification,
          reason: request.reason,
        },
      },
      actor,
      customerId: original.customerId ?? undefined,
    });
  }

  /**
   * Sends one of the current tenant's signed, unsent documents to DGII again. Throws 409 for a
   * document that is not one, and 502 (`DGII_ERROR`) when DGII does not take it.
   */
  async function submit(documentId: Types.ObjectId, actor: string): Promise<void> {
    let dgiiError;
    try {
      dgiiError = await trySubmit(documentId, actor);
    } catch (err) {
      if (!(err instanceof DocumentNotSubmittableError)) throw err;
      throw new AppError(409, 'CONFLICT', 'El comprobante ya fue enviado a la DGII, o anulado.');
    }
    if (dgiiError) throw new AppError(502, 'DGII_ERROR', dgiiError);
  }

  return { issueInvoice, issueNote, issueApiDocument, submit };
}

export type Invoicing = ReturnType<typeof createInvoicing>;
