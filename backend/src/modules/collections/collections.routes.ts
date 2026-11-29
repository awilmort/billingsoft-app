import express, { Router, type Request } from 'express';
import mongoose from 'mongoose';
import {
  buyPackRequestSchema,
  checkoutQuoteQuerySchema,
  packQuoteQuerySchema,
  providerLinkResponseSchema,
  startCheckoutRequestSchema,
  type OwnChargesResponse,
  type PackOrderResponse,
  type PackQuoteResponse,
  type PaymentMethodResponse,
} from '@billingsoft/shared';
import { z } from 'zod';
import { parseQuery, validateBody } from '../../middleware/validate';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import { isValidObjectId, Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import { dominicanDate } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import type { Transfers } from '../billing/transfers.service';
import type { Collections } from './collections.service';
import { eventEnvelopeSchema } from './events';
import { SIGNATURE_HEADER, verifySignature } from './signature';

/** Where HandyPay's webhook endpoint points: straight at the API, outside the browser guards. */
export const WEBHOOK_PATH = '/integrations/handypay/webhook';

/** HandyPay's own cap on a request body. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Whether `req` is a webhook delivery, whose body must reach its route unparsed. */
export const isHandyPayWebhook = (req: Pick<Request, 'path'>): boolean => req.path === WEBHOOK_PATH;

/**
 * `POST /integrations/handypay/webhook`: HandyPay's deliveries. Authenticated by the HMAC of the
 * exact bytes received (never by who sent them), so the body is read raw. A delivery is stored and
 * answered 200 once it is safely in the inbox, whatever applying it comes to: the inbox retries and
 * shows what needs a person, and answering errors for what is only unplaceable would get the
 * endpoint deactivated after ten of them. Only a bad signature (401), an unreadable body (400) or a
 * database that cannot store it (500, so HandyPay delivers again) is not a 200.
 */
export function handyPayWebhookRouter({
  collections,
  secret,
  logger,
}: {
  collections: Pick<Collections, 'receive'>;
  secret: string;
  logger: Logger;
}): Router {
  const router = Router();
  router.post('/', express.raw({ type: () => true, limit: MAX_BODY_BYTES }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(raw, req.get(SIGNATURE_HEADER), secret)) {
      logger.warn('A HandyPay webhook arrived with an invalid signature');
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Firma inválida.' } });
      return;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Cuerpo inválido.' } });
      return;
    }
    const envelope = eventEnvelopeSchema.safeParse(payload);
    if (!envelope.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Evento inválido.' } });
      return;
    }
    const { duplicate } = await collections.receive(envelope.data, payload);
    res.json({ received: true, duplicate });
  });
  return router;
}

const objectId = (id: unknown): Types.ObjectId => {
  if (typeof id !== 'string' || !isValidObjectId(id)) {
    throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
  }
  return new Types.ObjectId(id);
};

/**
 * The card on file and card payments of the active Organization, mounted inside `/api/subscription`
 * (so behind its session, tenant and `billing.subscription.manage` guards):
 * `GET /payment-method`, `POST /payment-method/checkout`, `POST /payment-method/portal`,
 * `DELETE /payment-method`, `GET /charges` and `POST /charges/:id/pay`.
 */
export function collectionsRouter({
  collections,
  subscriptions,
  transfers,
  logger,
  now,
}: {
  collections: Collections;
  subscriptions: Pick<Subscriptions, 'acceptTerms'>;
  /** The transfers reported for the charges listed, and whether transfers are offered. */
  transfers: Pick<Transfers, 'instructions' | 'latestOf'>;
  logger: Logger;
  now: () => Date;
}): Router {
  const router = Router();
  const organizationId = () => currentOrganizationId('Reading card collection');

  /** Records what the user did to its card, with the change, in the Organization's audit trail. */
  const audit = (
    req: Request,
    action:
      | 'collection.card_requested'
      | 'collection.auto_charge_stopped'
      | 'collection.subscription_canceled'
      | 'collection.subscription_resumed'
      | 'collection.pack_requested',
  ) =>
    mongoose.connection.transaction((session) =>
      recordAudit({ actor: userActor(req.user!.userId), action }, logger, session),
    );

  router.get('/payment-method', async (_req, res) => {
    const body: PaymentMethodResponse = await collections.status(organizationId());
    res.set('Cache-Control', 'no-store').json(body);
  });

  const originOf = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });

  router.get('/payment-method/quote', async (req, res) => {
    const query = parseQuery(
      checkoutQuoteQuerySchema.extend({ priceChange: z.enum(['true', 'false']).optional() }),
      req.query,
    );
    res.set('Cache-Control', 'no-store').json(
      await collections.quote(organizationId(), {
        ...(query.plan && { plan: query.plan }),
        ...(query.billingInterval && { billingInterval: query.billingInterval }),
        priceChange: query.priceChange === 'true',
      }),
    );
  });

  // Whoever subscribes ticks the box: the acceptance (version, who, when, from where) is kept.
  router.post(
    '/payment-method/checkout',
    validateBody(startCheckoutRequestSchema),
    async (req, res) => {
      const body = req.body as z.infer<typeof startCheckoutRequestSchema>;
      await subscriptions.acceptTerms(
        req.user!.userId,
        body.priceChange ? 'price_change' : 'subscribe',
        originOf(req),
      );
      const link = await collections.startCheckout(
        organizationId(),
        userActor(req.user!.userId),
        body,
      );
      await audit(req, 'collection.card_requested');
      res.json(providerLinkResponseSchema.parse(link));
    },
  );

  router.get('/packs/quote', async (req, res) => {
    const { quantity } = parseQuery(packQuoteQuerySchema, req.query);
    const priced = await collections.packQuote(organizationId(), quantity);
    const body: PackQuoteResponse = {
      quantity: priced.quantity,
      unitPrice: priced.unitPrice,
      quote: priced.quote,
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/packs/:orderId', async (req, res) => {
    const body: PackOrderResponse = await collections.packOrder(
      organizationId(),
      String(req.params.orderId),
    );
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/packs', validateBody(buyPackRequestSchema), async (req, res) => {
    const { quantity } = req.body as z.infer<typeof buyPackRequestSchema>;
    await subscriptions.acceptTerms(req.user!.userId, 'pack', originOf(req));
    const link = await collections.buyPack(organizationId(), quantity, userActor(req.user!.userId));
    await audit(req, 'collection.pack_requested');
    res.json(providerLinkResponseSchema.parse(link));
  });

  router.post('/payment-method/portal', async (_req, res) => {
    res.json(providerLinkResponseSchema.parse(await collections.portal(organizationId())));
  });

  // Takes the card off: the subscription stays, and its renewals are asked for with a payment link.
  router.delete('/payment-method', async (req, res) => {
    await collections.stopAutoCharge(organizationId(), userActor(req.user!.userId));
    await audit(req, 'collection.auto_charge_stopped');
    res.status(204).end();
  });

  // Cancels the subscription: it works to the end of the term it paid, and is never charged again.
  router.post('/cancel', async (req, res) => {
    await collections.cancel(organizationId(), userActor(req.user!.userId));
    await audit(req, 'collection.subscription_canceled');
    res.status(204).end();
  });

  // Takes the cancellation back while the paid term still runs.
  router.post('/resume', async (req, res) => {
    await collections.resume(organizationId(), userActor(req.user!.userId));
    await audit(req, 'collection.subscription_resumed');
    res.status(204).end();
  });

  router.get('/charges', async (_req, res) => {
    const charges = await collections.ownCharges(organizationId(), dominicanDate(now()));
    const reported = await transfers.latestOf(charges.map((charge) => charge.id));
    const body: OwnChargesResponse = {
      enabled: collections.enabled(),
      transferAvailable: (await transfers.instructions()).available,
      charges: charges.map((charge) => ({
        ...charge,
        ...(reported.has(charge.id) && { transfer: reported.get(charge.id) }),
      })),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/charges/:id/pay', async (req, res) => {
    const { url } = await collections.payLink(objectId(req.params.id), organizationId());
    res.json(providerLinkResponseSchema.parse({ url }));
  });

  return router;
}
