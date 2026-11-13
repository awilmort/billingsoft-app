import { planCatalog } from '@billingsoft/shared';
import { Router } from 'express';
import { currentPrices } from './planPrices';

/**
 * `/api/public/*`: what BillingSoft publishes to anyone who reaches the API through its sites, with
 * no session: the plans and their current prices, which the pricing page and the plan picker show
 * and an operator edits (BILLINGSOFT_ARCHITECTURE.md §4.6). Behind the edge secret like every
 * browser route, and cacheable for a minute: a price change shows within it.
 */
export function publicRouter(): Router {
  const router = Router();

  router.get('/plans', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60').json(planCatalog(await currentPrices()));
  });

  return router;
}
