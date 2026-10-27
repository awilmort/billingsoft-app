import { setWebhookRequestSchema, type SetWebhookRequest } from '@billingsoft/shared';
import { Router } from 'express';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { Webhooks } from './webhooks.service';

/**
 * `/api/webhook`: the Organization's webhook (implementation plan 11.2) — its URL, its secret
 * (shown once, when created or rotated) and the latest deliveries with where each stands. Mounted
 * behind `tenantFromSession`; needs `billing.api.manage`.
 */
export function webhooksRouter(webhooks: Webhooks): Router {
  const router = Router();
  router.use(requirePermission('billing.api.manage'));

  router.get('/', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await webhooks.get());
  });

  router.put('/', validateBody(setWebhookRequestSchema), async (req, res) => {
    const body = await webhooks.set((req.body as SetWebhookRequest).url, req.user!.userId);
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/rotate-secret', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await webhooks.rotateSecret(req.user!.userId));
  });

  router.delete('/', async (_req, res) => {
    await webhooks.remove();
    res.status(204).end();
  });

  return router;
}
