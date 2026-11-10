import {
  changeSubscriptionRequestSchema,
  type ChangeSubscriptionRequest,
  type SubscriptionResponse,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { Subscriptions } from './subscriptions.service';

/**
 * The subscription's read handler — plan, trial and this month's usage — shared by the dashboard
 * (`/api/subscription`) and the public API (`/v1/subscription`, which a partner reads for any of its
 * customers), each mounted behind its own authentication.
 */
export function subscriptionHandlers(subscriptions: Pick<Subscriptions, 'current'>) {
  return {
    get: (async (_req, res) => {
      const body: SubscriptionResponse = { subscription: await subscriptions.current() };
      res.set('Cache-Control', 'no-store').json(body);
    }) satisfies RequestHandler,
  };
}

/**
 * `/api/subscription`: the active Organization's plan and usage, and changing the plan. Mounted
 * behind `tenantFromSession`; needs `billing.subscription.manage`, like the amounts it shows.
 */
export function subscriptionRouter(
  subscriptions: Pick<Subscriptions, 'current' | 'change'>,
): Router {
  const router = Router();
  router.use(requirePermission('billing.subscription.manage'));
  router.get('/', subscriptionHandlers(subscriptions).get);
  router.patch('/', validateBody(changeSubscriptionRequestSchema), async (req, res) => {
    const body: SubscriptionResponse = {
      subscription: await subscriptions.change(
        req.body as ChangeSubscriptionRequest,
        req.user!.userId,
      ),
    };
    res.json(body);
  });
  return router;
}
