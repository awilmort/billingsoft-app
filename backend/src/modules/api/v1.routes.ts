import {
  annulSequencesRequestSchema,
  apiDocumentRequestSchema,
  DOCUMENT_ROUTES,
  rncSchema,
  type AnnulSequencesRequest,
  type ApiConfigTestResponse,
  type ApiDirectoryResponse,
  type ApiDocumentRequest,
  type ApiDocumentResponse,
  type AnnulSequencesResponse,
  type DgiiEnvironment,
  type DocumentRoute,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { apiKeyRateLimit } from '../../middleware/rateLimit';
import { parseQuery } from '../../middleware/validate';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { tenantFromApiKey } from '../../tenancy/organizationResolution';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import { DgiiRequestError } from '../dgii/http';
import type { Directory } from '../directory/directory.service';
import {
  findDocument,
  sendDocumentPdf,
  sendDocumentXml,
  toDetail,
} from '../documents/documents.routes';
import type { Invoicing } from '../documents/invoicing.service';
import { Organization } from '../organizations/organization.model';
import { AnnulmentRefusedError, type Annulments } from '../sequences/annulment.service';
import type { Sequences } from '../sequences/sequences.service';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import type { Transmission } from '../transmission/transmission.service';
import { idempotent } from './idempotency';
import { buildOpenApi, renderDocsPage } from './openapi';

const rncQuerySchema = z.object({ rnc: rncSchema });

export interface V1Dependencies {
  invoicing: Pick<Invoicing, 'issueApiDocument'>;
  transmission: Pick<Transmission, 'refresh'>;
  annulments: Pick<Annulments, 'annul'>;
  directory: Pick<Directory, 'lookup'>;
  sequences: Pick<Sequences, 'list'>;
  environment: DgiiEnvironment;
  now: () => Date;
}

/**
 * `/v1`: the public API (implementation plan 11; BILLINGSOFT_ARCHITECTURE.md §6.1), served by the
 * API itself, not through the frontend. Authenticated by API key, which acts for its whole
 * Organization; rate-limited per key; every route that creates a document needs an
 * `Idempotency-Key`. Its documentation (`/v1/openapi.json`, `/v1/docs`) is public.
 */
export function v1Router({
  invoicing,
  transmission,
  annulments,
  directory,
  sequences,
  environment,
  now,
}: V1Dependencies): Router {
  const router = Router();

  const spec = buildOpenApi();
  router.get('/openapi.json', (_req, res) => {
    res.json(spec);
  });
  router.get('/docs', (_req, res) => {
    res.type('html').send(renderDocsPage(spec));
  });

  router.use(tenantFromApiKey, apiKeyRateLimit());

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
    };
  }

  for (const route of Object.keys(DOCUMENT_ROUTES) as DocumentRoute[]) {
    router.post(
      `/${route}`,
      idempotent(async (req) => {
        const request: ApiDocumentRequest = parseQuery(apiDocumentRequestSchema(route), req.body);
        const { document, dgiiError } = await invoicing.issueApiDocument(
          request,
          `apiClient:${String(req.apiClient!._id)}`,
        );
        return { status: 201, body: await documentAnswer(document._id, dgiiError) };
      }),
    );
  }

  router.get('/documents/:id', async (req, res) => {
    res.json({ document: await toDetail(await findDocument(String(req.params.id))) });
  });

  router.get('/documents/:id/xml', async (req, res) => {
    sendDocumentXml(res, await findDocument(String(req.params.id)));
  });

  router.get('/documents/:id/pdf', async (req, res) => {
    await sendDocumentPdf(res, await findDocument(String(req.params.id)), environment);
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
        actor: `apiClient:${String(req.apiClient!._id)}`,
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

  router.get('/config/test', async (_req, res) => {
    const organization = await Organization.findById(currentOrganizationId('Checking the API key'));
    const [certificate, ranges] = await Promise.all([
      Certificate.findOne({ status: 'active' }),
      sequences.list(),
    ]);
    const body: ApiConfigTestResponse = {
      organization: { rnc: organization!.rnc, razonSocial: organization!.razonSocial },
      environment,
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
