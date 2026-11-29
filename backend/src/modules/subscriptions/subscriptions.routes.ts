import {
  acceptTermsRequestSchema,
  customPlanRequestSchema,
  startTransferRequestSchema,
  transferQuoteQuerySchema,
  type CustomPlanRequest,
  type StartTransferRequest,
  type SubscriptionResponse,
  type TransferReportedResponse,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { parseQuery, validateBody } from '../../middleware/validate';
import type { Transfers } from '../billing/transfers.service';
import { requirePermission } from '../roles/permissions';
import type { CancellationRequests } from './cancellationRequest';
import type { CustomPlanRequests } from './customPlanRequest';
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
 * `/api/subscription`: the active Organization's plan and usage, and how it pays. Mounted
 * behind `tenantFromSession`; needs `billing.subscription.manage`, like the amounts it shows.
 */
export function subscriptionRouter(
  subscriptions: Pick<Subscriptions, 'current' | 'acceptTerms' | 'startPaying'>,
  /** The card on file and card payments (`/payment-method`, `/charges`): when HandyPay is wired. */
  collections?: Router,
  /** Asking to cancel, for an Organization BillingSoft bills by hand (not by card). */
  cancellations?: Pick<CancellationRequests, 'request' | 'withdraw'>,
  /** Asking for a custom plan, for an Organization whose volume the largest plan does not cover. */
  customPlans?: Pick<CustomPlanRequests, 'request' | 'withdraw'>,
  /** Paying by bank transfer instead of a card (`/transfer`, `/charges/:id/transfer`). */
  transfers?: Pick<Transfers, 'instructions' | 'quote' | 'choose' | 'report'>,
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
  if (customPlans) {
    router.post('/custom-plan-request', validateBody(customPlanRequestSchema), async (req, res) => {
      await customPlans.request(req.user!.userId, (req.body as CustomPlanRequest).transactions);
      res.status(204).end();
    });
    router.delete('/custom-plan-request', async (req, res) => {
      await customPlans.withdraw(req.user!.userId);
      res.status(204).end();
    });
  }
  if (transfers) {
    // Where to send the money and the receipt; whether transfers are offered at all.
    router.get('/transfer', async (_req, res) => {
      res.set('Cache-Control', 'no-store').json(await transfers.instructions());
    });
    router.get('/transfer/quote', async (req, res) => {
      const query = parseQuery(transferQuoteQuerySchema, req.query);
      res
        .set('Cache-Control', 'no-store')
        .json(await transfers.quote(currentOrganizationId('Quoting a transfer'), query));
    });
    // Subscribes to the plan to pay by transfer, and reports the first payment.
    router.post('/transfer', validateBody(startTransferRequestSchema), async (req, res) => {
      const { plan, billingInterval } = req.body as StartTransferRequest;
      const body: TransferReportedResponse = {
        transfer: await transfers.choose(req.user!.userId, { plan, billingInterval }),
      };
      res.status(201).json(body);
    });
    // Reports that a charge was paid by transfer.
    router.post('/charges/:id/transfer', async (req, res) => {
      const body: TransferReportedResponse = {
        transfer: await transfers.report(req.user!.userId, String(req.params.id)),
      };
      res.status(201).json(body);
    });
  }
  // A partner ends its trial by starting to pay.
  router.post('/start-paying', async (req, res) => {
    const body: SubscriptionResponse = {
      subscription: await subscriptions.startPaying(req.user!.userId),
    };
    res.json(body);
  });
  return router;
}
