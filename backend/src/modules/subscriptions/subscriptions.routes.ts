import {
  acceptTermsRequestSchema,
  changeSubscriptionRequestSchema,
  type ChangeSubscriptionRequest,
  type SubscriptionResponse,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { CancellationRequests } from './cancellationRequest';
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
  subscriptions: Pick<Subscriptions, 'current' | 'change' | 'acceptTerms' | 'startPaying'>,
  /** The card on file and card payments (`/payment-method`, `/charges`): when HandyPay is wired. */
  collections?: Router,
  /** Asking to cancel, for an Organization BillingSoft bills by hand (not by card). */
  cancellations?: Pick<CancellationRequests, 'request' | 'withdraw'>,
): Router {
  const router = Router();
  router.use(requirePermission('billing.subscription.manage'));
  if (collections) router.use(collections);
  router.get('/', subscriptionHandlers(subscriptions).get);
  // The Organization accepts the terms and conditions in force (asked again whenever they change).
  router.post('/terms', validateBody(acceptTermsRequestSchema), async (req, res) => {
    await subscriptions.acceptTerms(req.user!.userId, 'login', {
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.status(204).end();
  });
  if (cancellations) {
    router.post('/cancellation-request', async (req, res) => {
      await cancellations.request(req.user!.userId);
      res.status(204).end();
    });
    router.delete('/cancellation-request', async (req, res) => {
      await cancellations.withdraw(req.user!.userId);
      res.status(204).end();
    });
  }
  // A partner ends its trial by starting to pay.
  router.post('/start-paying', async (req, res) => {
    const body: SubscriptionResponse = {
      subscription: await subscriptions.startPaying(req.user!.userId),
    };
    res.json(body);
  });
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
