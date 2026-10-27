import type { DgiiEnvironment, HealthResponse } from '@billingsoft/shared';
import { Router } from 'express';

export interface HealthDependencies {
  pingMongo: () => Promise<boolean>;
  dgiiEnvironment: DgiiEnvironment;
}

/**
 * `GET /health`: liveness of the API and its database, plus the DGII environment it targets. Render
 * uses it as the deploy health check; the frontend shows it on every surface.
 */
export function healthRouter({ pingMongo, dgiiEnvironment }: HealthDependencies): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    const mongoUp = await pingMongo();
    const body: HealthResponse = {
      status: mongoUp ? 'ok' : 'degraded',
      mongo: mongoUp ? 'up' : 'down',
      dgiiEnvironment,
    };
    res
      .set('Cache-Control', 'no-store')
      .status(mongoUp ? 200 : 503)
      .json(body);
  });

  return router;
}
