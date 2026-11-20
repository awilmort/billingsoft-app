import {
  decideRequestSchema,
  deliveryTargetSchema,
  receivedFilterSchema,
  type DecideRequest,
  type ReceivedDocumentDetail,
  type ReceivedDocumentListResponse,
  type ReceivedDocumentResponse,
  type ReceivedDocumentSummary,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { requestPrincipal } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { sendFiscalFile } from '../../lib/fiscalFiles';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { containsPattern } from '../../lib/search';
import { validateBody } from '../../middleware/validate';
import { renderPdf } from '../printing/pdf';
import { printedDocument } from '../printing/printedDocument';
import { requirePermission } from '../roles/permissions';
import { ApiClient } from '../apiClients/apiClient.model';
import { User } from '../users/user.model';
import { ApprovalDelivery } from './approvalDelivery.model';
import type { Approvals } from './approvals.service';
import { visibleReceived } from '../documents/environmentScope';
import { currentEnvironment } from '../organizations/environment';
import { ReceivedDocument, type ReceivedDocumentAttributes } from './receivedDocument.model';

export const RECEIVED_PAGE_SIZE = 25;

type StoredReceived = ReceivedDocumentAttributes & { _id: Types.ObjectId };

/** What the inbox reads of a document: none of its XML. */
type ListedReceived = Omit<StoredReceived, 'xml' | 'acknowledgmentXml'>;

function toSummary(document: ListedReceived): ReceivedDocumentSummary {
  return {
    id: String(document._id),
    type: document.documentType,
    encf: document.encf,
    issuerRnc: document.issuerRnc,
    issuerName: document.issuerName,
    issuedOn: document.issuedOn,
    total: document.total.toString(),
    receivedAt: document.receivedAt.toISOString(),
    decision: document.approval?.decision ?? null,
  };
}

const TARGET_ORDER = { dgii: 0, issuer: 1 } as const;

/** Who decided: the user's name, or `API: <key name>` for a decision made through the API. */
async function decidedByName(approval: NonNullable<StoredReceived['approval']>): Promise<string> {
  if (approval.apiClientId) {
    const client = await ApiClient.findById(approval.apiClientId, { name: 1 });
    return `API: ${client?.name ?? String(approval.apiClientId)}`;
  }
  const user = await User.findById(approval.decidedBy, { name: 1 });
  return user?.name ?? String(approval.decidedBy);
}

async function toDetail(document: StoredReceived): Promise<ReceivedDocumentDetail> {
  const { approval } = document;
  const [deliveries, decidedBy] = await Promise.all([
    ApprovalDelivery.find({ receivedDocumentId: document._id }),
    approval ? decidedByName(approval) : null,
  ]);
  return {
    ...toSummary(document),
    itbisTotal: document.itbisTotal?.toString(),
    referencedNcf: document.referencedNcf ?? undefined,
    securityCode: document.securityCode,
    fileName: document.fileName,
    approval: approval
      ? {
          decision: approval.decision,
          reason: approval.reason ?? undefined,
          decidedAt: approval.decidedAt.toISOString(),
          decidedBy: decidedBy!,
        }
      : null,
    deliveries: deliveries
      .sort((a, b) => TARGET_ORDER[a.target] - TARGET_ORDER[b.target])
      .map((delivery) => ({
        target: delivery.target,
        status: delivery.status,
        attempts: delivery.attempts,
        lastAttemptAt: delivery.lastAttemptAt?.toISOString(),
        nextAttemptAt: delivery.nextAttemptAt?.toISOString(),
        deliveredAt: delivery.deliveredAt?.toISOString(),
        messages: delivery.messages,
      })),
  };
}

const listQuerySchema = z.object({
  page: pageSchema,
  filter: receivedFilterSchema.optional().catch(undefined),
  /** Matches the issuer's name or RNC, or the e-NCF. */
  q: z.string().trim().max(100).optional().catch(undefined),
});

/** The filter of the inbox's query: its state and its search text. */
function listFilter(
  { filter, q }: z.infer<typeof listQuerySchema>,
  scope: Record<string, unknown>,
) {
  const conditions: Record<string, unknown>[] = Object.keys(scope).length > 0 ? [scope] : [];
  if (filter === 'undecided') conditions.push({ approval: { $exists: false } });
  else if (filter) conditions.push({ 'approval.decision': filter });
  if (q) {
    const pattern = containsPattern(q);
    conditions.push({ $or: [{ issuerName: pattern }, { issuerRnc: pattern }, { encf: pattern }] });
  }
  return conditions.length > 0 ? { $and: conditions } : {};
}

/**
 * The handlers of the documents other issuers sent the Organization (implementation plan 7.2) —
 * the inbox, a document, its XML, its printed representation and the acknowledgment answered for
 * it — and of the Organization's commercial approval of them, shared by the dashboard
 * (`/api/received`) and the public API (`/v1/received`), which mount them behind their own
 * authentication and permissions.
 */
export function receivedHandlers(approvals: Approvals) {
  /**
   * The document `id`, if the Organization may see it: in production, one received while it was
   * being certified is as unknown as one that does not exist.
   */
  const findVisible = async (id: string) => {
    const document = await approvals.findReceived(id);
    const scope = await visibleReceived();
    if (scope.environment && document.environment !== scope.environment) {
      throw new AppError(404, 'NOT_FOUND', 'Documento recibido no encontrado.');
    }
    return document;
  };

  const detailOf = async (id: string) => {
    const body: ReceivedDocumentResponse = { document: await toDetail(await findVisible(id)) };
    return body;
  };

  return {
    list: (async (req, res) => {
      const query = listQuerySchema.parse(req.query);
      const filter = listFilter(query, await visibleReceived());
      const { skip, limit } = pageWindow(query.page, RECEIVED_PAGE_SIZE);
      const [documents, total] = await Promise.all([
        ReceivedDocument.find(filter, { xml: 0, acknowledgmentXml: 0, 'approval.xml': 0 })
          .sort({ receivedAt: -1, _id: -1 })
          .skip(skip)
          .limit(limit),
        ReceivedDocument.countDocuments(filter),
      ]);
      const body: ReceivedDocumentListResponse = {
        documents: documents.map(toSummary),
        page: query.page,
        pageSize: RECEIVED_PAGE_SIZE,
        total,
      };
      res.json(body);
    }) satisfies RequestHandler,

    get: (async (req, res) => {
      res.json(await detailOf(String(req.params.id)));
    }) satisfies RequestHandler,

    xml: (async (req, res) => {
      const document = await findVisible(String(req.params.id));
      sendFiscalFile(
        res,
        'application/xml',
        `attachment; filename="${document.fileName}"`,
        document.xml,
      );
    }) satisfies RequestHandler,

    acknowledgment: (async (req, res) => {
      const document = await findVisible(String(req.params.id));
      const fileName = document.fileName.replace(/\.xml$/, '-ARECF.xml');
      sendFiscalFile(
        res,
        'application/xml',
        `attachment; filename="${fileName}"`,
        document.acknowledgmentXml,
      );
    }) satisfies RequestHandler,

    pdf: (async (req, res) => {
      const document = await findVisible(String(req.params.id));
      const printed = printedDocument(document.xml, {
        environment: await currentEnvironment(),
        summarized: false,
      });
      const fileName = document.fileName.replace(/\.xml$/, '.pdf');
      sendFiscalFile(
        res,
        'application/pdf',
        `inline; filename="${fileName}"`,
        await renderPdf(printed),
      );
    }) satisfies RequestHandler,

    decide: [
      validateBody(decideRequestSchema),
      (async (req, res) => {
        const id = String(req.params.id);
        const request = req.body as DecideRequest;
        const document = await findVisible(id);
        await approvals.decide({
          receivedDocumentId: document._id,
          decision: request.decision,
          reason: request.decision === 'rejected' ? request.reason : undefined,
          decidedBy: requestPrincipal(req),
        });
        res.status(201).json(await detailOf(id));
      }) satisfies RequestHandler,
    ],

    retryDelivery: (async (req, res) => {
      const target = deliveryTargetSchema.safeParse(req.params.target);
      if (!target.success) throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
      await findVisible(String(req.params.id));
      await approvals.retry(String(req.params.id), target.data);
      res.json(await detailOf(String(req.params.id)));
    }) satisfies RequestHandler,
  };
}

/**
 * `/api/received`: the inbox and the commercial approval, for the dashboard. Mounted behind
 * `tenantFromSession`. Reading needs `billing.received.view`; deciding and retrying a delivery,
 * `billing.received.decide`.
 */
export function receivedRouter(approvals: Approvals) {
  const handlers = receivedHandlers(approvals);
  const router = Router();
  const canView = requirePermission('billing.received.view');
  const canDecide = requirePermission('billing.received.decide');

  router.get('/', canView, handlers.list);
  router.get('/:id', canView, handlers.get);
  router.get('/:id/xml', canView, handlers.xml);
  router.get('/:id/acknowledgment', canView, handlers.acknowledgment);
  router.get('/:id/pdf', canView, handlers.pdf);
  router.post('/:id/decision', canDecide, ...handlers.decide);
  router.post('/:id/deliveries/:target/retry', canDecide, handlers.retryDelivery);

  return router;
}
