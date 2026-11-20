import {
  ATTENTION_LIST_SIZE,
  type Dashboard,
  type DocumentStatus,
  type Permission,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Contingencies } from '../contingency/contingency.service';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import { visibleDocuments, visibleReceived } from '../documents/environmentScope';
import { EcfDocument } from '../documents/ecfDocument.model';
import { toSummary, WITHOUT_XML } from '../documents/documents.routes';
import { currentEnvironment } from '../organizations/environment';
import { ReceivedDocument } from '../receiving/receivedDocument.model';
import { resolvePermissions } from '../roles/permissions';
import { healthByType, type Sequences } from '../sequences/sequences.service';

/** Statuses of documents DGII has not settled: unsent, being validated, or without an answer. */
const AWAITING_DGII: DocumentStatus[] = ['signed', 'in_process', 'unresolved'];
const NEEDS_ATTENTION: DocumentStatus[] = [...AWAITING_DGII, 'rejected'];

/**
 * `GET /api/dashboard`: a summary of the active Organization for the dashboard's home
 * (implementation plan 8.2). Mounted behind `tenantFromSession`. A section is included only when
 * the active membership may see what it summarizes, so the summary never shows more than the
 * pages behind it would.
 */
export function dashboardRouter(
  sequences: Pick<Sequences, 'list'>,
  contingencies: Pick<Contingencies, 'listOpenOfTenant'>,
  now: () => Date,
): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const granted = await resolvePermissions(req.membership!);
    const may = (permission: Permission) => granted.includes(permission);
    const body: Dashboard = { dgii: { environment: await currentEnvironment() } };

    if (may('billing.invoices.view')) {
      const scope = await visibleDocuments();
      const [recent, attention, awaitingDgii, rejected] = await Promise.all([
        EcfDocument.find(scope, WITHOUT_XML)
          .sort({ createdAt: -1, _id: -1 })
          .limit(ATTENTION_LIST_SIZE),
        EcfDocument.find({ ...scope, status: { $in: NEEDS_ATTENTION } }, WITHOUT_XML)
          .sort({ createdAt: -1, _id: -1 })
          .limit(ATTENTION_LIST_SIZE),
        EcfDocument.countDocuments({ ...scope, status: { $in: AWAITING_DGII } }),
        EcfDocument.countDocuments({ ...scope, status: 'rejected' }),
      ]);
      body.documents = {
        recent: recent.map(toSummary),
        attention: attention.map(toSummary),
        awaitingDgii,
        rejected,
      };
    }

    if (may('billing.sequences.manage')) {
      body.sequences = healthByType(await sequences.list());
    }

    if (may('billing.certificates.manage')) {
      const active = await Certificate.findOne({ status: 'active' });
      body.certificate = active
        ? { state: certificateState(active, now()), validTo: active.validTo.toISOString() }
        : { state: 'none' };
    }

    if (may('billing.invoices.view') || may('billing.contingency.manage')) {
      body.contingencies = await contingencies.listOpenOfTenant();
    }

    if (may('billing.received.view')) {
      body.approvals = {
        awaiting: await ReceivedDocument.countDocuments({
          ...(await visibleReceived()),
          approval: { $exists: false },
        }),
      };
    }

    res.json(body);
  });

  return router;
}
