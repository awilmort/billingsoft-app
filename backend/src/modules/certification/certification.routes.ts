import {
  advanceSimulationRequestSchema,
  certificationModeRequestSchema,
  certificationSetSchema,
  certificationStageSchema,
  confirmationKeySchema,
  confirmRequestSchema,
  importSetRequestSchema,
  portalPasswordRequestSchema,
  signFileRequestSchema,
  type AdvanceSimulationRequest,
  type CertificationModeRequest,
  type CertificationState,
  type ConfirmRequest,
  type ImportSetRequest,
  type PortalPasswordRequest,
  type SetProgress,
  type SignedFileResponse,
  type SignFileRequest,
  type SimulationProgress,
} from '@billingsoft/shared';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { requestActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { validateBody } from '../../middleware/validate';
import { sendFiscalFile } from '../../lib/fiscalFiles';
import { sendDocumentPdf } from '../documents/documents.routes';
import type { Certification } from './certification.service';
import type { AutomatedCertification } from './automatedCertification';

/** The upload of a data set: the only request of the browser API that outgrows its small body limit. */
const SET_UPLOAD_PATH = /^\/api\/certification\/sets\/[a-z]+$/;
const SET_UPLOAD_LIMIT = '3mb';

/** Whether `req` uploads a data set: app.ts leaves its body to this router, behind the permission check. */
export const isSetUpload = (req: Request) =>
  req.method === 'POST' && SET_UPLOAD_PATH.test(req.path);

const kindSchema = z.enum(['ecf', 'rfce', 'consumer', 'acecf']);

/** A route parameter parsed with `schema`, or 404: a path that names nothing is not found. */
function param<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'No encontrado.');
  return parsed.data;
}

/**
 * The automated certification, which the dashboard and the embeddable component share: where it
 * stands, the DGII portal password, and running or pausing the process. Mount it behind a front
 * door and the permission to certify.
 */
export function automatedCertificationRouter(
  certification: Certification,
  automated: AutomatedCertification,
): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const body: CertificationState = await certification.state();
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.put(
    '/automation/password',
    validateBody(portalPasswordRequestSchema),
    async (req, res) => {
      await automated.savePassword((req.body as PortalPasswordRequest).password);
      const body: CertificationState = await certification.state();
      res.json(body);
    },
  );

  router.post('/automation/start', async (req, res) => {
    await automated.run(requestActor(req));
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  router.post('/automation/pause', async (_req, res) => {
    await automated.pause();
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  return router;
}

/**
 * `/api/certification`: the e-CF issuer certification wizard, in both ways of completing it (the
 * guided one, and the automated one it shares with the embeddable component). Mounted behind
 * `tenantFromSession` and `billing.certification.manage`.
 */
export function certificationRouter(
  certification: Certification,
  automated: AutomatedCertification,
): Router {
  const router = Router();
  router.use(automatedCertificationRouter(certification, automated));

  router.post('/start', validateBody(certificationModeRequestSchema), async (req, res) => {
    await certification.start((req.body as CertificationModeRequest).mode);
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  router.put('/mode', validateBody(certificationModeRequestSchema), async (req, res) => {
    await certification.setMode((req.body as CertificationModeRequest).mode);
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  router.put('/confirmations/:key', validateBody(confirmRequestSchema), async (req, res) => {
    const key = param(confirmationKeySchema, req.params.key);
    await certification.confirm(key, (req.body as ConfirmRequest).done, req.user!.userId);
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  router.put('/stages/:stage', validateBody(confirmRequestSchema), async (req, res) => {
    const stage = param(certificationStageSchema, req.params.stage);
    await certification.markStage(stage, (req.body as ConfirmRequest).done, req.user!.userId);
    const body: CertificationState = await certification.state();
    res.json(body);
  });

  router.post('/sign/:kind', validateBody(signFileRequestSchema), async (req, res) => {
    const kind = param(z.enum(['application', 'declaration']), req.params.kind);
    const body: SignedFileResponse = await certification.signFile(
      kind,
      (req.body as SignFileRequest).xml,
      requestActor(req),
    );
    res.json(body);
  });

  router.post(
    '/sets/:set',
    express.json({ limit: SET_UPLOAD_LIMIT }),
    validateBody(importSetRequestSchema),
    async (req, res) => {
      const set = param(certificationSetSchema, req.params.set);
      const body: SetProgress = await certification.importSet(
        set,
        Buffer.from((req.body as ImportSetRequest).xlsx, 'base64'),
        requestActor(req),
      );
      res.status(201).json(body);
    },
  );

  router.post('/sets/:set/advance', async (req, res) => {
    const body: SetProgress = await certification.advance(
      param(certificationSetSchema, req.params.set),
    );
    res.json(body);
  });

  router.post(
    '/simulation/advance',
    validateBody(advanceSimulationRequestSchema),
    async (req, res) => {
      const body: SimulationProgress = await certification.advanceSimulation(
        (req.body as AdvanceSimulationRequest).retry,
        requestActor(req),
      );
      res.json(body);
    },
  );

  router.get('/sets/:set/documents/:kind/:key/xml', async (req, res) => {
    const file = await certification.documentFile(
      param(certificationSetSchema, req.params.set),
      param(z.string().regex(/^E\d{12}$/), req.params.key),
      param(kindSchema, req.params.kind),
    );
    sendFiscalFile(res, 'application/xml', `attachment; filename="${file.fileName}"`, file.xml);
  });

  // The printed representation of a simulation document (step 5): under this router's permission,
  // not the documents', so certifying never needs to read the Organization's fiscal documents.
  router.get('/documents/:id/pdf', async (req, res) => {
    await sendDocumentPdf(res, await certification.simulationDocument(String(req.params.id)));
  });

  return router;
}
