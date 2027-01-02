import {
  annulSequencesRequestSchema,
  apiDocumentPreviewRequestSchema,
  apiDocumentRequestSchema,
  certificationStatusOf,
  portalPasswordRequestSchema,
  DOCUMENT_ROUTES,
  planCatalog,
  rncSchema,
  type AnnulSequencesRequest,
  type ApiConfigTestResponse,
  type ApiDirectoryResponse,
  type ApiDocumentRequest,
  type ApiDocumentResponse,
  type PrintedDocumentResponse,
  type ApiOnboardingResponse,
  type AnnulSequencesResponse,
  type ApiCertificationResponse,
  type DocumentPreviewResponse,
  type DocumentRoute,
  type PortalPasswordRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { apiClientActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { apiKeyRateLimit, failedApiKeyRateLimit } from '../../middleware/rateLimit';
import { parseQuery, validateBody } from '../../middleware/validate';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { tenantFromApiKey } from '../../tenancy/organizationResolution';
import { Certificate } from '../certificates/certificate.model';
import type { CertificateHandlers } from '../certificates/certificates.routes';
import { certificateState } from '../certificates/certificateState';
import type { AutomatedCertification } from '../certification/automatedCertification';
import type { CertificationFactsReader } from '../certification/certificationFacts';
import { DgiiRequestError } from '../dgii/http';
import type { Directory } from '../directory/directory.service';
import {
  findDocument,
  listDocuments,
  sendDocumentPdf,
  sendDocumentXml,
  toDetail,
} from '../documents/documents.routes';
import { printOf } from '../documents/documentPdf';
import { issuedAmounts, issuedOtherCurrency, issuedTotals } from '../documents/issuedContent';
import type { embedHandlers } from '../embed/embed.routes';
import type { Invoicing } from '../documents/invoicing.service';
import type { Onboarding } from '../onboarding/onboarding.service';
import { currentEnvironment } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import { linkRequestHandlers } from '../partners/linkRequests.routes';
import type { LinkRequests } from '../partners/linkRequests.service';
import { partnerHandlers, requirePartner } from '../partners/partners.routes';
import type { Partners } from '../partners/partners.service';
import { currentPrices } from '../billing/planPrices';
import { statementHandlers } from '../partners/statement.routes';
import type { PartnerStatementService } from '../partners/statement.service';
import type { incomeHandlers } from '../billing/income.routes';
import { subscriptionHandlers } from '../subscriptions/subscriptions.routes';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import { receivedHandlers } from '../receiving/received.routes';
import type { Approvals } from '../receiving/approvals.service';
import { AnnulmentRefusedError, type Annulments } from '../sequences/annulment.service';
import { sequencesHandlers } from '../sequences/sequences.routes';
import type { Sequences } from '../sequences/sequences.service';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import type { Transmission } from '../transmission/transmission.service';
import { webhookHandlers } from '../webhooks/webhooks.routes';
import type { Webhooks } from '../webhooks/webhooks.service';
import { idempotent } from './idempotency';
import conformanceTotals from './conformance/totals.json';
import { buildOpenApi, renderDocsPage } from './openapi';

const rncQuerySchema = z.object({ rnc: rncSchema });

export interface V1Dependencies {
  invoicing: Pick<Invoicing, 'issueApiDocument' | 'previewApiDocument'>;
  transmission: Pick<Transmission, 'refresh'>;
  annulments: Pick<Annulments, 'annul'>;
  directory: Pick<Directory, 'lookup'>;
  sequences: Pick<Sequences, 'list' | 'record' | 'state'>;
  onboarding: Pick<Onboarding, 'checklist'>;
  approvals: Approvals;
  webhooks: Webhooks;
  partners: Partners;
  linkRequests: LinkRequests;
  certificates: CertificateHandlers;
  certification: {
    facts: Pick<CertificationFactsReader, 'currentProcess'>;
    automated: AutomatedCertification;
  };
  embed: ReturnType<typeof embedHandlers>;
  statements: Pick<PartnerStatementService, 'current'>;
  subscriptions: Pick<Subscriptions, 'current'>;
  income: ReturnType<typeof incomeHandlers>;
  now: () => Date;
}

/**
 * `/v1`: the public API (implementation plan 11; BILLINGSOFT_ARCHITECTURE.md §6.1), served by the
 * API itself, not through the frontend. Authenticated by API key, which acts for its whole
 * Organization — or, for a partner's key naming a customer in the `BillingSoft-Organization`
 * header, for that customer (§6.4); rate-limited per key and Organization; every route that
 * creates a document needs an `Idempotency-Key`. Its documentation (`/v1/openapi.json`,
 * `/v1/docs`) and its conformance cases (`/v1/conformance/totals.json`) are public.
 *
 * Routes are registered here, flat, so the operations table that documents them can be checked
 * against them; the handlers they share with the dashboard live in their own modules.
 */
export function v1Router({
  invoicing,
  transmission,
  annulments,
  directory,
  sequences,
  onboarding,
  approvals,
  webhooks,
  partners,
  linkRequests,
  certificates,
  certification,
  embed,
  statements,
  subscriptions,
  income,
  now,
}: V1Dependencies): Router {
  const router = Router();

  const spec = buildOpenApi();
  router.get('/openapi.json', (_req, res) => {
    res.json(spec);
  });
  // Public like the documentation: the cases an integrator checks its own arithmetic against.
  router.get('/conformance/totals.json', (_req, res) => {
    res.json(conformanceTotals);
  });
  router.get('/docs', (_req, res) => {
    res.type('html').send(renderDocsPage(spec));
  });

  router.use(failedApiKeyRateLimit(), tenantFromApiKey, apiKeyRateLimit());

  /** The API's answer for a document just issued. */
  async function documentAnswer(
    documentId: Types.ObjectId,
    dgiiError?: string,
  ): Promise<ApiDocumentResponse> {
    const [document, submission] = await Promise.all([
      findDocument(String(documentId)),
      DgiiSubmission.findOne({ documentId }).sort({ submittedAt: -1, _id: -1 }),
    ]);
    return {
      documentId: String(document._id),
      encf: document.encf,
      type: document.documentType,
      status: document.status,
      trackId: submission?.trackId ?? undefined,
      dgiiError,
      externalRef: document.externalRef ?? undefined,
      total: document.total.toString(),
      totals: issuedTotals(document.xml),
      ...issuedAmounts(document.xml),
      otherCurrency: issuedOtherCurrency(document.xml),
      securityCode: document.securityCode,
      qrUrl: printOf(document).timbreUrl,
    };
  }

  for (const route of Object.keys(DOCUMENT_ROUTES) as DocumentRoute[]) {
    router.post(
      `/${route}`,
      idempotent(async (req) => {
        const request: ApiDocumentRequest = parseQuery(apiDocumentRequestSchema(route), req.body);
        const { document, dgiiError } = await invoicing.issueApiDocument(
          request,
          apiClientActor(req.apiClient!._id),
        );
        return { status: 201, body: await documentAnswer(document._id, dgiiError) };
      }),
    );
  }

  router.post('/documents/preview', async (req, res) => {
    const request = parseQuery(apiDocumentPreviewRequestSchema, req.body);
    const body: DocumentPreviewResponse = {
      preview: await invoicing.previewApiDocument(request),
    };
    res.json(body);
  });

  router.get('/onboarding', async (_req, res) => {
    const environment = await currentEnvironment();
    const body: ApiOnboardingResponse = {
      environment,
      certification: certificationStatusOf(environment),
      onboarding: await onboarding.checklist(currentOrganizationId('Reading the onboarding')),
    };
    res.json(body);
  });

  router.get('/certificate', certificates.active);
  router.post('/certificate', ...certificates.upload);

  const certificationAnswer = async (): Promise<ApiCertificationResponse> => ({
    process: await certification.facts.currentProcess(),
  });
  router.get('/certification', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await certificationAnswer());
  });
  router.put(
    '/certification/portal-password',
    validateBody(portalPasswordRequestSchema),
    async (req, res) => {
      await certification.automated.savePassword((req.body as PortalPasswordRequest).password);
      res.json(await certificationAnswer());
    },
  );
  router.post('/certification/start', async (req, res) => {
    await certification.automated.run(apiClientActor(req.apiClient!._id));
    res.json(await certificationAnswer());
  });
  router.post('/certification/pause', async (_req, res) => {
    await certification.automated.pause();
    res.json(await certificationAnswer());
  });
  router.post('/certification/sessions', ...embed.createSession);

  router.get('/documents', listDocuments);

  router.get('/documents/:id', async (req, res) => {
    res.json({ document: await toDetail(await findDocument(String(req.params.id))) });
  });

  router.get('/documents/:id/xml', async (req, res) => {
    sendDocumentXml(res, await findDocument(String(req.params.id)));
  });

  router.get('/documents/:id/print', async (req, res) => {
    const body: PrintedDocumentResponse = {
      print: printOf(await findDocument(String(req.params.id))),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/documents/:id/pdf', async (req, res) => {
    await sendDocumentPdf(res, await findDocument(String(req.params.id)));
  });

  router.post('/documents/:id/refresh-status', async (req, res) => {
    const document = await findDocument(String(req.params.id));
    try {
      await transmission.refresh(document._id);
    } catch {
      throw new AppError(502, 'DGII_ERROR', 'No se pudo consultar a la DGII. Intente de nuevo.');
    }
    res.json({ document: await toDetail(await findDocument(String(document._id))) });
  });

  router.post('/sequences/annul', async (req, res) => {
    const request: AnnulSequencesRequest = parseQuery(annulSequencesRequestSchema, req.body);
    try {
      const annulment = await annulments.annul({
        ranges: request.ranges,
        actor: apiClientActor(req.apiClient!._id),
      });
      const body: AnnulSequencesResponse = {
        count: annulment.count,
        outcome: annulment.outcome,
        fileName: annulment.fileName,
      };
      res.json(body);
    } catch (err) {
      if (err instanceof AnnulmentRefusedError) {
        throw new AppError(400, 'VALIDATION_ERROR', err.problems.join(' '), {
          ranges: err.problems.join(' '),
        });
      }
      if (err instanceof DgiiRequestError) {
        throw new AppError(502, 'DGII_ERROR', `La DGII no aceptó la anulación: ${err.dgiiMessage}`);
      }
      throw err;
    }
  });

  const sequenceHandlers = sequencesHandlers(sequences);
  router.get('/sequences', sequenceHandlers.list);
  router.post('/sequences', ...sequenceHandlers.record);

  const received = receivedHandlers(approvals);
  router.get('/received', received.list);
  router.get('/received/:id', received.get);
  router.get('/received/:id/xml', received.xml);
  router.get('/received/:id/acknowledgment', received.acknowledgment);
  router.get('/received/:id/pdf', received.pdf);
  router.post('/received/:id/decision', ...received.decide);
  router.post('/received/:id/deliveries/:target/retry', received.retryDelivery);

  const webhook = webhookHandlers(webhooks);
  router.get('/webhook', webhook.get);
  router.put('/webhook', ...webhook.set);
  router.post('/webhook/rotate-secret', webhook.rotateSecret);
  router.delete('/webhook', webhook.remove);

  router.get('/plans', async (_req, res) => {
    res.json(planCatalog(await currentPrices()));
  });
  router.get('/subscription', subscriptionHandlers(subscriptions).get);

  const customers = partnerHandlers(partners);
  router.get('/partner/organizations', requirePartner, customers.list);
  router.post('/partner/organizations', requirePartner, ...customers.create);
  router.get('/partner/organizations/:id', requirePartner, customers.get);
  router.patch('/partner/organizations/:id', requirePartner, ...customers.update);
  router.delete('/partner/organizations/:id', requirePartner, customers.remove);
  const links = linkRequestHandlers(linkRequests);
  router.delete('/partner/organizations/:id/link', requirePartner, links.release);
  router.post('/partner/link-requests', requirePartner, ...links.create);
  router.get('/partner/link-requests/:id', requirePartner, links.get);
  router.delete('/partner/link-requests/:id', requirePartner, links.cancel);
  router.get('/partner/statement', requirePartner, statementHandlers(statements).get);
  router.get('/own/payments', ...income.list);

  router.get('/config/test', async (_req, res) => {
    const organization = await Organization.findById(currentOrganizationId('Checking the API key'));
    const [certificate, ranges] = await Promise.all([
      Certificate.findOne({ status: 'active' }),
      sequences.list(),
    ]);
    const body: ApiConfigTestResponse = {
      organization: { rnc: organization!.rnc, razonSocial: organization!.razonSocial },
      environment: organization!.ambiente,
      certificate: certificate ? certificateState(certificate, now()) : 'none',
      usableTypes: [
        ...new Set(ranges.filter((range) => range.usable).map((r) => r.sequence.documentType)),
      ],
    };
    res.json(body);
  });

  router.get('/directory', async (req, res) => {
    const { rnc } = parseQuery(rncQuerySchema, req.query);
    const entry = await directory.lookup(rnc);
    if (!entry) throw new AppError(404, 'NOT_FOUND', 'That issuer is not in the DGII directory.');
    const body: ApiDirectoryResponse = {
      rnc: entry.rnc,
      name: entry.name,
      receptionUrl: entry.receptionUrl ?? undefined,
      approvalUrl: entry.approvalUrl ?? undefined,
      authenticationUrl: entry.authenticationUrl ?? undefined,
    };
    res.json(body);
  });

  return router;
}
