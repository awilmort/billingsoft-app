import {
  startContingencyRequestSchema,
  type ContingencyListResponse,
  type ContingencyResponse,
  type StartContingencyRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { Contingencies } from './contingency.service';

/**
 * `/api/contingencies`: the Organization's contingency periods (implementation plan 9.1). Mounted
 * behind `tenantFromSession`; needs `billing.contingency.manage` (offline-signing periods are
 * BillingSoft's own and only listed here).
 */
export function contingenciesRouter(contingencies: Contingencies): Router {
  const router = Router();
  router.use(requirePermission('billing.contingency.manage'));

  router.get('/', async (_req, res) => {
    const body: ContingencyListResponse = { contingencies: await contingencies.list() };
    res.json(body);
  });

  router.post('/', validateBody(startContingencyRequestSchema), async (req, res) => {
    const body: ContingencyResponse = {
      contingency: await contingencies.start(req.body as StartContingencyRequest, req.user!.userId),
    };
    res.status(201).json(body);
  });

  router.post('/:id/end', async (req, res) => {
    const body: ContingencyResponse = {
      contingency: await contingencies.end(String(req.params.id), req.user!.userId),
    };
    res.json(body);
  });

  router.post('/:id/regularize', async (req, res) => {
    const body: ContingencyResponse = {
      contingency: await contingencies.regularize(String(req.params.id), req.user!.userId),
    };
    res.json(body);
  });

  return router;
}
