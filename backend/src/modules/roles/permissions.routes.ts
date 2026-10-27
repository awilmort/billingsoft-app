import { PERMISSIONS, type PermissionCatalogResponse } from '@billingsoft/shared';
import { Router } from 'express';

/** `GET /api/permissions`: the full catalog, which the role editor renders its choices from. */
export function permissionsRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const body: PermissionCatalogResponse = { permissions: [...PERMISSIONS] };
    res.json(body);
  });

  return router;
}
