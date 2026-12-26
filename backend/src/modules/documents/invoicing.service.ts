import {
  ECF_TYPE_RULES,
  formatAmount,
  isModifiable,
  linesWithTip,
  type DocumentPreview,
  type EcfType,
  type IssueInvoice,
  type IssueNote,
  type UnmodifiableStatus,
} from '@billingsoft/shared';
import Big from 'big.js';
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
import { EcfInvoiceError, parseEcfInvoice } from '../ecf/ecfInvoice';
import { generateEcfXml } from '../ecf/ecfXml';
import { inPesos } from '../ecf/otherCurrency';
import { computeTotals } from '../ecf/totals';
import { Organization } from '../organizations/organization.model';
import { NoSequenceAvailableError } from '../sequences/sequences.service';
import {
  DocumentNotSubmittableError,
  type Transmission,
} from '../transmission/transmission.service';
import type { EcfDocumentAttributes } from './ecfDocument.model';
import { issuedAmounts, issuedOtherCurrency, issuedTotals } from './issuedContent';
import type { DocumentDraft, IssueRequest, Issuing } from './issuing.service';
import { checkReference, creditableOn } from './references';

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

/** A document as `issuing` takes it, before saying who asks: what issuing and previewing build. */
type Built = Omit<IssueRequest, 'actor'>;

/** What a request states of the document itself, whatever its type: the part every draft shares. */
type DocumentBody = Pick<
  IssueInvoice,
  'currency' | 'incomeType' | 'payment' | 'pricesIncludeTax' | 'adjustments' | 'legalTip' | 'lines'
>;

/** Whether `request` writes its amounts in its other currency. */
const isPricedInCurrency = ({ currency }: Pick<DocumentBody, 'currency'>) =>
  currency?.amountsIn === 'currency';

/**
 * `request`'s body as a draft states it: in DOP, whichever currency the request is written in, and
 * with the legal-tip default applied to each line.
 */
function bodyOf(request: DocumentBody) {
  const { currency, adjustments } = request;
  const lines = linesWithTip(request);
  return {
    currency: currency && { code: currency.code, rate: currency.rate },
    incomeType: request.incomeType,
    payment: request.payment,
    pricesIncludeTax: request.pricesIncludeTax,
    ...(currency && isPricedInCurrency(request)
      ? inPesos({ lines, adjustments }, currency.rate)
      : { lines, adjustments }),
  };
}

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

  /** The draft of `request`, a document of any type but a note, for the current tenant. */
  async function invoiceDraft(request: IssueInvoice): Promise<Built> {
    const documentIssuer = await issuer();
    // Tenant-scoped: another Organization's customer is not found, exactly like an unknown one.
    const customer = request.customerId ? await Customer.findById(request.customerId) : null;
    if (request.customerId && !customer) throw invalid('customerId', 'Seleccione un cliente.');
    const body = bodyOf(request);
    const { total } = computeTotals(body.lines, body);
    const rules = ECF_TYPE_RULES[request.type].buyer;
    if (!customer && mustIdentify(rules, total)) throw unidentifiedBuyer(rules.ids);

    return {
      draft: {
        ...body,
        type: request.type,
        issuedOn: issueDate(request.payment),
        issuer: documentIssuer,
        buyer: customer ? buyerOf(customer, request.type, total) : undefined,
      },
      customerId: customer?._id,
    };
  }

  /**
   * The draft of a document an API client described in full (implementation plan 11.1): its buyer
   * given inline, its reference (for notes) naming the document it modifies. Dated today; the
   * engine's rules for the type refuse what does not fit.
   */
  async function apiDraft(request: ApiDocumentRequest): Promise<Built> {
    const rules = ECF_TYPE_RULES[request.type];
    const { buyer, reference } = request;
    return {
      draft: {
        ...bodyOf(request),
        type: request.type,
        issuedOn: issueDate(request.payment),
        issuer: await issuer(),
        buyer: buyer && {
          rnc: buyer.rnc,
          foreignId: buyer.foreignId,
          razonSocial: buyer.name,
          ...(rules.buyer.contact && { email: buyer.email, address: buyer.address }),
        },
        reference,
      },
      externalRef: request.externalRef,
    };
  }

  /**
   * The draft of the note `request` on `original`, one of the current tenant's documents. Its buyer
   * is the original's; a credit note credits at most what is left of it. Throws 409 for a document
   * no note can modify.
   */
  async function noteDraft(original: StoredDocument, request: IssueNote): Promise<Built> {
    if (!isModifiable(original.status)) {
      throw new AppError(409, 'CONFLICT', UNMODIFIABLE[original.status as UnmodifiableStatus]);
    }
    const body = bodyOf(request);
    // Checked again where the note is numbered (references.ts), against a note issued meanwhile.
    if (ECF_TYPE_RULES[request.type].creditNote) {
      const total = computeTotals(body.lines, body).total;
      const creditable = await creditableOn(original);
      if (total.gt(creditable)) {
        throw invalid(
          'lines',
          `La nota acreditaría DOP ${formatAmount(total.toFixed(2))}, más de lo que queda por acreditar de este comprobante (DOP ${formatAmount(creditable.toFixed(2))}).`,
        );
      }
    }

    return {
      draft: {
        ...body,
        type: request.type,
        issuedOn: issueDate(request.payment),
        issuer: await issuer(),
        buyer: original.buyerName
          ? {
              rnc: original.buyerRnc ?? undefined,
              foreignId: original.buyerForeignId ?? undefined,
              razonSocial: original.buyerName,
            }
          : undefined,
        reference: {
          ncf: original.encf,
          issuedOn: original.issuedOn,
          modification: request.modification,
          reason: request.reason,
        },
      },
      customerId: original.customerId ?? undefined,
    };
  }

  /**
   * What issuing `built` would state, without issuing it: the document is generated by the engine
   * itself (with a placeholder e-NCF, which only decides the type), unsigned, and read back as an
   * issued one is, after, for a note, the checks on the document it modifies. So a preview that
   * passes is a document issuing accepts, and its amounts are the ones issuing states.
   */
  async function previewOf({ draft }: Built): Promise<DocumentPreview> {
    let xml;
    try {
      const invoice = parseEcfInvoice({
        ...draft,
        encf: `E${draft.type}0000000001`,
        sequenceExpiresOn: ECF_TYPE_RULES[draft.type].sequenceExpires ? draft.issuedOn : undefined,
        signedAt: now(),
      });
      await checkReference(invoice);
      xml = generateEcfXml(invoice).xml;
    } catch (err) {
      throw issuingError(err, draft.type);
    }
    return {
      ...issuedAmounts(xml),
      totals: issuedTotals(xml),
      otherCurrency: issuedOtherCurrency(xml),
    };
  }

  /**
   * Refuses, with BillingSoft's totals, a request whose `expectedTotal` is not the total `preview`
   * states, in the currency the request is written in: what a point of sale charged must be what
   * is invoiced, so nothing is issued otherwise.
   */
  function checkExpectedTotal(
    request: ApiDocumentRequest,
    { totals, otherCurrency }: DocumentPreview,
  ): void {
    if (request.expectedTotal === undefined) return;
    const expected = new Big(request.expectedTotal);
    const compared =
      otherCurrency && isPricedInCurrency(request)
        ? { code: otherCurrency.code, total: otherCurrency.totals.total }
        : { code: 'DOP', total: totals.total };
    if (expected.eq(compared.total)) return;
    throw new AppError(
      409,
      'TOTAL_MISMATCH',
      `El total esperado (${compared.code} ${formatAmount(expected.toFixed(2))}) no es el que BillingSoft emitiría (${compared.code} ${formatAmount(compared.total)}). No se emitió nada.`,
      undefined,
      { expectedTotal: expected.toFixed(2), totals, otherCurrency },
    );
  }

  /** Issues a document of any type but a note for the current tenant as `actor`, then sends it. */
  const issueInvoice = async (request: IssueInvoice, actor: string) =>
    issueAndSend({ ...(await invoiceDraft(request)), actor });

  /**
   * Issues a document an API client described in full, as `actor`, then sends it; 409
   * `TOTAL_MISMATCH` when it states an `expectedTotal` that is not the document's.
   */
  async function issueApiDocument(request: ApiDocumentRequest, actor: string) {
    const built = await apiDraft(request);
    if (request.expectedTotal !== undefined) {
      checkExpectedTotal(request, await previewOf(built));
    }
    return issueAndSend({ ...built, actor });
  }

  /** Issues the note `request` on `original` as `actor`, then sends it. */
  const issueNote = async (original: StoredDocument, request: IssueNote, actor: string) =>
    issueAndSend({ ...(await noteDraft(original, request)), actor });

  const previewInvoice = async (request: IssueInvoice) => previewOf(await invoiceDraft(request));
  /** What `request` would state; 409 `TOTAL_MISMATCH` when its `expectedTotal` is not the total. */
  async function previewApiDocument(request: ApiDocumentRequest) {
    const preview = await previewOf(await apiDraft(request));
    checkExpectedTotal(request, preview);
    return preview;
  }
  const previewNote = async (original: StoredDocument, request: IssueNote) =>
    previewOf(await noteDraft(original, request));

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

  return {
    issueInvoice,
    issueNote,
    issueApiDocument,
    previewInvoice,
    previewNote,
    previewApiDocument,
    submit,
  };
}

export type Invoicing = ReturnType<typeof createInvoicing>;
