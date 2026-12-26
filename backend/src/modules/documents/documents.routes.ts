import {
  documentFiltersSchema,
  ECF_TYPE_RULES,
  issueInvoiceRequestSchema,
  issueNoteRequestSchema,
  type DocumentDetail,
  type DocumentFilters,
  type DocumentListResponse,
  type DocumentPreviewResponse,
  type DocumentResponse,
  type DocumentStatus,
  type DocumentSummary,
  type IssueDocumentResponse,
  type IssueInvoice,
  type IssueNote,
} from '@billingsoft/shared';
import { Router, type RequestHandler, type Response } from 'express';
import { Types, type HydratedDocument } from 'mongoose';
import { CSV_BYTE_ORDER_MARK, csvRow } from '../../lib/csv';
import { AppError } from '../../lib/errors';
import { sendFiscalFile, setFiscalFileHeaders } from '../../lib/fiscalFiles';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { containsPattern } from '../../lib/search';
import { parseQuery, validateBody } from '../../middleware/validate';
import { pricedInOtherCurrency } from '../ecf/otherCurrency';
import { BuyerApproval } from '../receiving/buyerApproval.model';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { requirePermission } from '../roles/permissions';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import type { DocumentEvents } from './documentEvents';
import { renderDocumentPdf } from './documentPdf';
import { EcfDocument, type EcfDocumentAttributes } from './ecfDocument.model';
import { visibleDocuments } from './environmentScope';
import type { Invoicing } from './invoicing.service';
import { issuedContent, issuedOtherCurrency, issuedTotals } from './issuedContent';
import { creditableOn } from './references';

export const DOCUMENTS_PAGE_SIZE = 25;

type StoredDocument = EcfDocumentAttributes & { _id: Types.ObjectId };

/** What a list reads of a document: none of its XML. */
type ListedDocument = Omit<StoredDocument, 'xml' | 'summaryXml'>;
export const WITHOUT_XML = { xml: 0, summaryXml: 0 } as const;

/** Newest first, as every list of documents is. */
/** How often an idle status stream says it is alive, so proxies do not close it. */
export const HEARTBEAT_MS = 15_000;
/** How long a status stream stays open before the browser reconnects. */
export const STREAM_LIFETIME_MS = 5 * 60_000;
const NEWEST_FIRST = { createdAt: -1, _id: -1 } as const;

export function toSummary(document: ListedDocument): DocumentSummary {
  return {
    id: String(document._id),
    type: document.documentType,
    encf: document.encf,
    issuedOn: document.issuedOn,
    buyerName: document.buyerName ?? undefined,
    buyerRnc: document.buyerRnc ?? undefined,
    buyerForeignId: document.buyerForeignId ?? undefined,
    referencedNcf: document.referencedNcf ?? undefined,
    externalRef: document.externalRef ?? undefined,
    total: document.total.toString(),
    status: document.status,
    createdAt: document.createdAt.toISOString(),
    contingency: document.contingencyId ? true : undefined,
  };
}

export async function toDetail(document: StoredDocument): Promise<DocumentDetail> {
  const [submissions, buyerApproval, notes, referenced, creditable] = await Promise.all([
    DgiiSubmission.find({ documentId: document._id }).sort({ submittedAt: 1, _id: 1 }),
    BuyerApproval.findOne({ documentId: document._id }, { xml: 0 }),
    EcfDocument.find({ referencedNcf: document.encf }, WITHOUT_XML).sort({ createdAt: 1, _id: 1 }),
    document.referencedNcf
      ? EcfDocument.findOne({ encf: document.referencedNcf }, { _id: 1 })
      : undefined,
    creditableOn(document),
  ]);
  const { incomeType, pricesIncludeTax, lines, adjustments } = issuedContent(document.xml);
  const otherCurrency = issuedOtherCurrency(document.xml);
  return {
    ...toSummary(document),
    securityCode: document.securityCode,
    fileName: document.fileName,
    submissions: submissions.map((submission) => ({
      route: submission.route,
      trackId: submission.trackId ?? undefined,
      status: submission.status,
      messages: submission.messages.map(({ code, message }) => ({
        code: code ?? undefined,
        message,
      })),
      submittedAt: submission.submittedAt.toISOString(),
      resolvedAt: submission.resolvedAt?.toISOString(),
    })),
    buyerApproval: buyerApproval
      ? {
          decision: buyerApproval.decision,
          reason: buyerApproval.reason ?? undefined,
          decidedAt: buyerApproval.decidedAt,
          receivedAt: buyerApproval.receivedAt.toISOString(),
        }
      : undefined,
    incomeType,
    lines,
    pricesIncludeTax: pricesIncludeTax || undefined,
    adjustments,
    totals: issuedTotals(document.xml),
    otherCurrency,
    pricedInOtherCurrency:
      otherCurrency && pricedInOtherCurrency({ lines, adjustments }, otherCurrency.rate),
    referencedDocumentId: referenced ? String(referenced._id) : undefined,
    notes: notes.map((note) => {
      const { id, type, encf, issuedOn, total, status } = toSummary(note);
      return { id, type, encf, issuedOn, total, status };
    }),
    creditable: creditable.toFixed(2),
  };
}

/** The current tenant's document `id`; 404 for a malformed id exactly as for an unknown one. */
export async function findDocument(id: string): Promise<HydratedDocument<EcfDocumentAttributes>> {
  const document = Types.ObjectId.isValid(id) ? await EcfDocument.findById(id) : null;
  if (!document) throw new AppError(404, 'NOT_FOUND', 'Comprobante no encontrado.');
  return document;
}

/** Answers a document's signed XML, as issued. */
export function sendDocumentXml(res: Response, document: StoredDocument): void {
  sendFiscalFile(
    res,
    'application/xml',
    `attachment; filename="${document.fileName}"`,
    document.xml,
  );
}

/** Answers a document's printed representation (PDF), rendered from its signed XML. */
export async function sendDocumentPdf(res: Response, document: StoredDocument): Promise<void> {
  const fileName = document.fileName.replace(/\.xml$/, '.pdf');
  sendFiscalFile(
    res,
    'application/pdf',
    `inline; filename="${fileName}"`,
    await renderDocumentPdf(document),
  );
}

/** The query of the documents `filters` select (the tenant's own, by its plugin). */
function documentQuery({ type, status, customerId, from, to, q, externalRef }: DocumentFilters) {
  return {
    ...(type && { documentType: type }),
    ...(status && { status }),
    ...(customerId && { customerId: new Types.ObjectId(customerId) }),
    ...((from ?? to) && { issuedOn: { ...(from && { $gte: from }), ...(to && { $lte: to }) } }),
    ...(q && { encf: containsPattern(q) }),
    ...(externalRef && { externalRef }),
  };
}

/** Each status in words, as the dashboard shows it (the API speaks Spanish, architecture §5.5). */
const STATUS_NAMES: Record<DocumentStatus, string> = {
  signed: 'Firmado, sin enviar',
  in_process: 'En proceso',
  accepted: 'Aceptado',
  conditionally_accepted: 'Aceptado condicional',
  rejected: 'Rechazado',
  unresolved: 'Sin respuesta de la DGII',
  annulled: 'Anulado',
};

/** The export's columns, and a document's record. */
const EXPORT_HEADER = [
  'e-NCF',
  'Tipo',
  'Tipo de comprobante',
  'Fecha de emisión',
  'Cliente',
  'RNC o cédula',
  'Identificación extranjera',
  'e-NCF modificado',
  'Total (DOP)',
  'Estado',
];
const exportRecord = (document: ListedDocument) =>
  csvRow([
    document.encf,
    document.documentType,
    ECF_TYPE_RULES[document.documentType].name,
    document.issuedOn,
    document.buyerName ?? undefined,
    document.buyerRnc ?? undefined,
    document.buyerForeignId ?? undefined,
    document.referencedNcf ?? undefined,
    document.total.toString(),
    STATUS_NAMES[document.status],
  ]);

/**
 * The Organization's documents, filtered (`type`, `status`, `customerId`, `from`, `to`, `q`) and
 * paged, newest first: the dashboard's list and the public API's (`GET /v1/documents`).
 */
export const listDocuments: RequestHandler = async (req, res) => {
  const page = pageSchema.parse(req.query.page);
  const query = {
    ...documentQuery(parseQuery(documentFiltersSchema, req.query)),
    ...(await visibleDocuments()),
  };
  const { skip, limit } = pageWindow(page, DOCUMENTS_PAGE_SIZE);
  const [documents, total] = await Promise.all([
    EcfDocument.find(query, WITHOUT_XML).sort(NEWEST_FIRST).skip(skip).limit(limit),
    EcfDocument.countDocuments(query),
  ]);
  const body: DocumentListResponse = {
    documents: documents.map(toSummary),
    page,
    pageSize: DOCUMENTS_PAGE_SIZE,
    total,
  };
  res.json(body);
};

/**
 * `/api/documents`: the Organization's issued documents (implementation plans 6.1–6.2, 8.1) — the
 * list, filtered and exported, a document, its XML and its printed representation (PDF) — and the
 * notes issued on one. Mounted behind `tenantFromSession`. Reading needs `billing.invoices.view`;
 * sending one again and issuing a note, `billing.invoices.manage`; a note voiding a document, also
 * `billing.invoices.void`.
 */
export function documentsRouter(
  invoicing: Pick<Invoicing, 'issueNote' | 'previewNote' | 'submit'>,
  documentEvents: Pick<DocumentEvents, 'subscribe'>,
) {
  const router = Router();
  const canView = requirePermission('billing.invoices.view');
  const canManage = requirePermission('billing.invoices.manage');
  const canVoid = requirePermission('billing.invoices.void');
  const canVoidIfVoiding: RequestHandler = (req, res, next) =>
    (req.body as IssueNote).modification === 'void' ? canVoid(req, res, next) : next();

  router.get('/', canView, listDocuments);

  // Every document the filters select, as CSV, written as it is read.
  router.get('/export', canView, async (req, res) => {
    const query = {
      ...documentQuery(parseQuery(documentFiltersSchema, req.query)),
      ...(await visibleDocuments()),
    };
    setFiscalFileHeaders(res, 'text/csv; charset=utf-8', 'attachment; filename="comprobantes.csv"');
    res.write(CSV_BYTE_ORDER_MARK + csvRow(EXPORT_HEADER));
    for await (const document of EcfDocument.find(query, WITHOUT_XML).sort(NEWEST_FIRST).cursor()) {
      res.write(exportRecord(document));
    }
    res.end();
  });

  // Server-Sent Events: each change of a document's status, as DGII's verdicts arrive, so the
  // dashboard asks for the new state instead of polling for it. The stream ends after
  // STREAM_LIFETIME_MS, and the browser reconnects: the session is checked again, and no proxy in
  // between keeps an idle connection for ever.
  router.get('/events', canView, (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const unsubscribe = documentEvents.subscribe(
      String(currentOrganizationId('Streaming document changes')),
      ({ documentId, status }) => res.write(`data: ${JSON.stringify({ documentId, status })}\n\n`),
    );
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS);
    const lifetime = setTimeout(() => res.end(), STREAM_LIFETIME_MS);
    res.on('close', () => {
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(lifetime);
    });
  });

  router.get('/:id', canView, async (req, res) => {
    const body: DocumentResponse = {
      document: await toDetail(await findDocument(String(req.params.id))),
    };
    res.json(body);
  });

  router.get('/:id/xml', canView, async (req, res) => {
    sendDocumentXml(res, await findDocument(String(req.params.id)));
  });

  router.get('/:id/pdf', canView, async (req, res) => {
    await sendDocumentPdf(res, await findDocument(String(req.params.id)));
  });

  router.post('/:id/submit', canManage, async (req, res) => {
    const document = await findDocument(String(req.params.id));
    await invoicing.submit(document._id, `user:${String(req.user!.userId)}`);
    const body: DocumentResponse = {
      document: await toDetail(await findDocument(String(document._id))),
    };
    res.json(body);
  });

  router.post(
    '/:id/notes/preview',
    canManage,
    validateBody(issueNoteRequestSchema),
    async (req, res) => {
      const original = await findDocument(String(req.params.id));
      const body: DocumentPreviewResponse = {
        preview: await invoicing.previewNote(original, req.body as IssueNote),
      };
      res.json(body);
    },
  );

  router.post(
    '/:id/notes',
    canManage,
    validateBody(issueNoteRequestSchema),
    canVoidIfVoiding,
    async (req, res) => {
      const original = await findDocument(String(req.params.id));
      const { document, dgiiError } = await invoicing.issueNote(
        original,
        req.body as IssueNote,
        `user:${String(req.user!.userId)}`,
      );
      // Read again: sending it has changed its status.
      const body: IssueDocumentResponse = {
        document: await toDetail(await findDocument(String(document._id))),
        dgiiError,
      };
      res.status(201).json(body);
    },
  );

  return router;
}

/**
 * `/api/invoices`: issues a document of any type but a note and sends it to DGII (implementation
 * plans 6.1, 8.1). Mounted behind `tenantFromSession`; needs `billing.invoices.manage`.
 */
export function invoicesRouter(invoicing: Pick<Invoicing, 'issueInvoice' | 'previewInvoice'>) {
  const router = Router();

  // What issuing would state, to show before it is issued: the same rules, nothing issued.
  router.post(
    '/preview',
    requirePermission('billing.invoices.manage'),
    validateBody(issueInvoiceRequestSchema),
    async (req, res) => {
      const body: DocumentPreviewResponse = {
        preview: await invoicing.previewInvoice(req.body as IssueInvoice),
      };
      res.json(body);
    },
  );

  router.post(
    '/',
    requirePermission('billing.invoices.manage'),
    validateBody(issueInvoiceRequestSchema),
    async (req, res) => {
      const { document, dgiiError } = await invoicing.issueInvoice(
        req.body as IssueInvoice,
        `user:${String(req.user!.userId)}`,
      );
      // Read again: sending it has changed its status.
      const body: IssueDocumentResponse = {
        document: await toDetail(await findDocument(String(document._id))),
        dgiiError,
      };
      res.status(201).json(body);
    },
  );

  return router;
}
