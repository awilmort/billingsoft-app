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
import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { sendFiscalFile } from '../../lib/fiscalFiles';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { containsPattern } from '../../lib/search';
import { validateBody } from '../../middleware/validate';
import { renderPdf } from '../printing/pdf';
import { printedDocument } from '../printing/printedDocument';
import { requirePermission } from '../roles/permissions';
import { User } from '../users/user.model';
import { ApprovalDelivery } from './approvalDelivery.model';
import type { Approvals } from './approvals.service';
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

async function toDetail(document: StoredReceived): Promise<ReceivedDocumentDetail> {
  const { approval } = document;
  const [deliveries, decidedBy] = await Promise.all([
    ApprovalDelivery.find({ receivedDocumentId: document._id }),
    approval ? User.findById(approval.decidedBy, { name: 1 }) : null,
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
          decidedBy: decidedBy?.name ?? String(approval.decidedBy),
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
function listFilter({ filter, q }: z.infer<typeof listQuerySchema>) {
  const conditions: Record<string, unknown>[] = [];
  if (filter === 'undecided') conditions.push({ approval: { $exists: false } });
  else if (filter) conditions.push({ 'approval.decision': filter });
  if (q) {
    const pattern = containsPattern(q);
    conditions.push({ $or: [{ issuerName: pattern }, { issuerRnc: pattern }, { encf: pattern }] });
  }
  return conditions.length > 0 ? { $and: conditions } : {};
}

/**
 * `/api/received`: the documents other issuers sent the Organization (implementation plan 7.2) —
 * the inbox, a document, its XML, its printed representation and the acknowledgment answered for
 * it — and the Organization's commercial approval of them. Mounted behind `tenantFromSession`.
 * Reading needs `billing.received.view`; deciding and retrying a delivery, `billing.received.decide`.
 */
export function receivedRouter(approvals: Approvals) {
  const router = Router();
  const canView = requirePermission('billing.received.view');
  const canDecide = requirePermission('billing.received.decide');

  const detailOf = async (id: string) => {
    const body: ReceivedDocumentResponse = {
      document: await toDetail(await approvals.findReceived(id)),
    };
    return body;
  };

  router.get('/', canView, async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const filter = listFilter(query);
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
  });

  router.get('/:id', canView, async (req, res) => {
    res.json(await detailOf(String(req.params.id)));
  });

  router.get('/:id/xml', canView, async (req, res) => {
    const document = await approvals.findReceived(String(req.params.id));
    sendFiscalFile(
      res,
      'application/xml',
      `attachment; filename="${document.fileName}"`,
      document.xml,
    );
  });

  router.get('/:id/acknowledgment', canView, async (req, res) => {
    const document = await approvals.findReceived(String(req.params.id));
    const fileName = document.fileName.replace(/\.xml$/, '-ARECF.xml');
    sendFiscalFile(
      res,
      'application/xml',
      `attachment; filename="${fileName}"`,
      document.acknowledgmentXml,
    );
  });

  router.get('/:id/pdf', canView, async (req, res) => {
    const document = await approvals.findReceived(String(req.params.id));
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
  });

  router.post('/:id/decision', canDecide, validateBody(decideRequestSchema), async (req, res) => {
    const id = String(req.params.id);
    const request = req.body as DecideRequest;
    const document = await approvals.findReceived(id);
    await approvals.decide({
      receivedDocumentId: document._id,
      decision: request.decision,
      reason: request.decision === 'rejected' ? request.reason : undefined,
      userId: req.user!.userId,
    });
    res.status(201).json(await detailOf(id));
  });

  router.post('/:id/deliveries/:target/retry', canDecide, async (req, res) => {
    const target = deliveryTargetSchema.safeParse(req.params.target);
    if (!target.success) throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
    await approvals.retry(String(req.params.id), target.data);
    res.json(await detailOf(String(req.params.id)));
  });

  return router;
}
