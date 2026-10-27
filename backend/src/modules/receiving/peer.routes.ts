import express, {
  Router,
  type ErrorRequestHandler,
  type Request,
  type Response as ExpressResponse,
} from 'express';
import { peerRateLimit } from '../../middleware/rateLimit';
import { SigningRefusedError } from '../certificates/certificateCustody';
import type { PeerReceiver } from './receiver.service';

/** The largest document a peer may send: far more than any e-CF (one of 1,000 lines is < 1 MB). */
export const MAX_PEER_XML_BYTES = 5 * 1024 * 1024;

const NO_XML = 'Envíe el documento XML en el campo "xml" de un formulario multipart/form-data.';
const UNAVAILABLE = 'El receptor no puede acusar recibo en este momento. Intente más tarde.';

/** The `xml` field of a multipart form (DGII's format for every service), or null. */
async function xmlField(req: Request): Promise<string | null> {
  const contentType = req.get('Content-Type');
  if (!Buffer.isBuffer(req.body) || !contentType) return null;
  try {
    const form = await new Response(req.body, {
      headers: { 'Content-Type': contentType },
    }).formData();
    const field = form.get('xml');
    if (field === null) return null;
    return typeof field === 'string' ? field : await field.text();
  } catch {
    return null;
  }
}

function sendText(res: ExpressResponse, status: number, text: string): void {
  res.status(status).type('text/plain; charset=utf-8').send(text);
}

/** A body over the limit, answered in the endpoints' own plain-text terms. */
const tooLarge: ErrorRequestHandler = (err: { type?: string }, _req, res, next) => {
  if (err.type !== 'entity.too.large') return next(err);
  sendText(res, 413, 'El documento es demasiado grande.');
};

/**
 * `/fe/*`: the peer endpoints every Organization registers in DGII's directory (implementation
 * plan 7.1; "Descripción Técnica Emisores Electrónicos", January 2026), called by other taxpayers'
 * systems directly on api.billingsoft.net — never through the frontend, so without its edge secret,
 * sessions or CSRF guard. DGII's paths, matched regardless of case as DGII requires.
 *
 * - `POST /fe/recepcion/api/ecf`: an e-CF issued to an Organization, answered with its signed
 *   acknowledgment (ARECF), or 400 when there is nobody here to acknowledge it.
 * - `POST /fe/aprobacioncomercial/api/ecf`: a buyer's commercial approval of a document an
 *   Organization issued, answered 200 or 400, as DGII specifies.
 *
 * DGII's optional authentication service is not offered: it would only prove the sender holds a
 * certificate, which the signature every document carries already proves (architecture §3.4).
 */
export function peerRouter(receiver: PeerReceiver): Router {
  const router = Router();
  router.use(peerRateLimit());
  router.use(express.raw({ type: 'multipart/form-data', limit: MAX_PEER_XML_BYTES }), tooLarge);

  router.post('/recepcion/api/ecf', async (req, res) => {
    const xml = await xmlField(req);
    if (xml === null) {
      sendText(res, 400, NO_XML);
      return;
    }
    let answer;
    try {
      answer = await receiver.receiveEcf(xml);
    } catch (err) {
      if (!(err instanceof SigningRefusedError)) throw err;
      sendText(res, 503, UNAVAILABLE);
      return;
    }
    if (answer.outcome === 'refused') sendText(res, 400, answer.message);
    else res.status(200).type('application/xml; charset=utf-8').send(answer.arecf);
  });

  router.post('/aprobacioncomercial/api/ecf', async (req, res) => {
    const xml = await xmlField(req);
    if (xml === null) {
      sendText(res, 400, NO_XML);
      return;
    }
    const answer = await receiver.receiveApproval(xml);
    if (answer.outcome === 'refused') sendText(res, 400, answer.message);
    else res.status(200).end();
  });

  return router;
}
