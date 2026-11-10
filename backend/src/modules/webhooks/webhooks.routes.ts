import { setWebhookRequestSchema, type SetWebhookRequest } from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { requestActor } from '../../lib/actor';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { Webhooks } from './webhooks.service';

/**
 * The webhook's handlers (implementation plan 11.2) — its URL, its secret (shown once, when
 * created or rotated) and the latest deliveries with where each stands — shared by the dashboard
 * (`/api/webhook`) and the public API (`/v1/webhook`), which each mount them behind their own
 * authentication. Changes are attributed to whoever asked: the user or the API key.
 */
export function webhookHandlers(webhooks: Webhooks) {
  return {
    get: (async (_req, res) => {
      res.set('Cache-Control', 'no-store').json(await webhooks.get());
    }) satisfies RequestHandler,

    set: [
      validateBody(setWebhookRequestSchema),
      (async (req, res) => {
        const body = await webhooks.set((req.body as SetWebhookRequest).url, requestActor(req));
        res.set('Cache-Control', 'no-store').json(body);
      }) satisfies RequestHandler,
    ],

    rotateSecret: (async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await webhooks.rotateSecret(requestActor(req)));
    }) satisfies RequestHandler,

    remove: (async (_req, res) => {
      await webhooks.remove();
      res.status(204).end();
    }) satisfies RequestHandler,
  };
}

/**
 * `/api/webhook`: the Organization's webhook for the dashboard. Mounted behind
 * `tenantFromSession`; needs `billing.api.manage`.
 */
export function webhooksRouter(webhooks: Webhooks): Router {
  const handlers = webhookHandlers(webhooks);
  const router = Router();
  router.use(requirePermission('billing.api.manage'));
  router.get('/', handlers.get);
  router.put('/', ...handlers.set);
  router.post('/rotate-secret', handlers.rotateSecret);
  router.delete('/', handlers.remove);
  return router;
}
