import {
  createLinkRequestSchema,
  type CreateLinkRequest,
  type LinkRequestResponse,
  type OrganizationProvider,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { requestActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { LinkRequests } from './linkRequests.service';

/** The handlers of `/v1/partner/link-requests` and of unlinking; mount behind `requirePartner`. */
export function linkRequestHandlers(links: LinkRequests) {
  return {
    create: [
      validateBody(createLinkRequestSchema),
      (async (req, res) => {
        const body: LinkRequestResponse = {
          linkRequest: await links.create(req.body as CreateLinkRequest, requestActor(req)),
        };
        res.status(201).json(body);
      }) satisfies RequestHandler,
    ],

    get: (async (req, res) => {
      const body: LinkRequestResponse = { linkRequest: await links.get(String(req.params.id)) };
      res.json(body);
    }) satisfies RequestHandler,

    cancel: (async (req, res) => {
      await links.cancel(String(req.params.id), requestActor(req));
      res.status(204).end();
    }) satisfies RequestHandler,

    release: (async (req, res) => {
      await links.release(String(req.params.id), requestActor(req));
      res.status(204).end();
    }) satisfies RequestHandler,
  };
}

/** Handing the Organization to a provider, or taking it back, is its owner's alone. */
const requireOwner: RequestHandler = (req, _res, next) => {
  if (!req.membership?.isOrgOwner) {
    throw new AppError(403, 'FORBIDDEN', 'Solo el dueño de la organización puede hacer esto.');
  }
  next();
};

/**
 * `/api/provider`: the partner that manages the Organization, and those that ask to. Mounted behind
 * `tenantFromSession`; seen by whoever manages the subscription, decided by the owner.
 */
export function providerRouter(links: LinkRequests): Router {
  const router = Router();
  router.use(requirePermission('billing.subscription.manage'));
  router.get('/', async (req, res) => {
    const body: OrganizationProvider = await links.provider(req.membership!.isOrgOwner);
    res.set('Cache-Control', 'no-store').json(body);
  });
  router.post('/requests/:id/approve', requireOwner, async (req, res) => {
    await links.approve(String(req.params.id), requestActor(req));
    res.status(204).end();
  });
  router.post('/requests/:id/reject', requireOwner, async (req, res) => {
    await links.reject(String(req.params.id), requestActor(req));
    res.status(204).end();
  });
  router.delete('/', requireOwner, async (req, res) => {
    await links.leave(requestActor(req));
    res.status(204).end();
  });
  return router;
}
