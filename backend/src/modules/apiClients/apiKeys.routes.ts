import {
  createApiKeyRequestSchema,
  type ApiKeyListResponse,
  type CreatedApiKeyResponse,
  type CreateApiKeyRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { ApiKeys } from './apiKeys.service';

/**
 * `/api/api-keys`: the Organization's API keys (implementation plan 11.1). Mounted behind
 * `tenantFromSession`; needs `billing.api.manage`. The key itself appears only in the answer that
 * creates it.
 */
export function apiKeysRouter(apiKeys: ApiKeys, now: () => Date): Router {
  const router = Router();
  router.use(requirePermission('billing.api.manage'));

  router.get('/', async (_req, res) => {
    const body: ApiKeyListResponse = { keys: await apiKeys.list() };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/', validateBody(createApiKeyRequestSchema), async (req, res) => {
    const body: CreatedApiKeyResponse = await apiKeys.create(
      (req.body as CreateApiKeyRequest).name,
      req.user!.userId,
    );
    res.set('Cache-Control', 'no-store').status(201).json(body);
  });

  router.post('/:id/revoke', async (req, res) => {
    res.json({ apiKey: await apiKeys.revoke(String(req.params.id), req.user!.userId, now()) });
  });

  return router;
}
