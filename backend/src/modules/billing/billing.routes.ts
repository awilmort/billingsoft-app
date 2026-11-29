import {
  approveTransferRequestSchema,
  createPriceChangeRequestSchema,
  lockOrganizationRequestSchema,
  rejectTransferRequestSchema,
  type ApproveTransferRequest,
  type LockOrganizationRequest,
  type RejectTransferRequest,
  grantTermRequestSchema,
  type GrantTermRequest,
  type CreatePriceChangeRequest,
  type PriceChangesResponse,
  billingPlansResponseSchema,
  CHARGE_STATUSES,
  generateChargeRequestSchema,
  payLinkRequestSchema,
  periodSchema,
  pricedPlanIdSchema,
  recordPaymentRequestSchema,
  reversePaymentRequestSchema,
  setPlanPriceRequestSchema,
  updateBillingOrganizationRequestSchema,
  updateBillingSettingsRequestSchema,
  voidChargeRequestSchema,
  type BillingOrganizationListResponse,
  type BillingOverview,
  type BillingRequestsResponse,
  type BillingPlansResponse,
  type BillingSettingsResponse,
  type ChargeDetailResponse,
  type ChargeListResponse,
  type GenerateChargeRequest,
  type GenerateChargeResponse,
  type PayLinkRequest,
  type PayLinkResponse,
  type ProviderEventsResponse,
  type PaymentListResponse,
  type PaymentResponse,
  type RecordPaymentRequest,
  type ReversePaymentRequest,
  type RunBillingResponse,
  type SetPlanPriceRequest,
  type UpdateBillingOrganizationRequest,
  type UpdateBillingSettingsRequest,
  type VoidChargeRequest,
} from '@billingsoft/shared';
import { Router, type Request } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import { z } from 'zod';
import { addDays, dominicanDate, dominicanMidnight } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { pageSchema } from '../../lib/pagination';
import { parseQuery, validateBody } from '../../middleware/validate';
import { Organization } from '../organizations/organization.model';
import { isPrepaid } from '../subscriptions/entitlement';
import { recordPlatformAudit } from '../platform/platformAudit';
import { PlatformUser } from '../platform/platformUser.model';
import type { BillingReads } from './billing.reads';
import { BillingCharge } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import type { PaymentDocument } from './payments.service';
import { sendDocumentPdf, sendDocumentXml } from '../documents/documents.routes';
import type { ChargeDocument, Charges } from './charges.service';
import type { Payments } from './payments.service';
import type { Collections } from '../collections/collections.service';
import type { CollectionDiagnostics } from '../collections/diagnostics';
import type { IssuerResolver } from './issuer';
import { listPlans, setPlanPrice } from './planPrices';
import type { Locks } from './locks';
import type { PriceChanges } from './priceChanges.service';
import type { Transfers } from './transfers.service';
import { getBillingSettings, saveBillingSettings } from './settings';

export interface BillingRouterDependencies {
  logger: Logger;
  now: () => Date;
  charges: Charges;
  payments: Payments;
  /** Card collection through HandyPay: pay links, the event inbox and its health. */
  collections: Collections;
  /** What the console reads to tell whether HandyPay and BillingSoft agree. */
  diagnostics: CollectionDiagnostics;
  /** Price changes for Organizations already subscribed. */
  priceChanges: PriceChanges;
  /** Transfers Organizations say they made: confirmed or rejected here. */
  transfers: Transfers;
  /** Locking an Organization that does not pay, by hand. */
  locks: Locks;
  reads: BillingReads;
  issuer: IssuerResolver;
}

/** The operator who made the request, as the records of what they did name them. */
async function operatorOf(req: Request) {
  const operator = await PlatformUser.findById(req.operator!.platformUserId);
  if (!operator) throw new AppError(401, 'UNAUTHENTICATED', 'Inicie sesión para continuar.');
  return operator;
}

/** `id` as an ObjectId; 404 for a malformed one exactly as for an unknown one. */
function objectId(id: unknown): Types.ObjectId {
  if (typeof id !== 'string' || !isValidObjectId(id)) {
    throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
  }
  return new Types.ObjectId(id);
}

const chargesQuerySchema = z.object({
  page: pageSchema,
  status: z.enum(CHARGE_STATUSES).optional().catch(undefined),
  overdue: z.literal('true').optional().catch(undefined),
  period: periodSchema.optional().catch(undefined),
  organizationId: z.string().trim().min(1).optional().catch(undefined),
});

const paymentsQuerySchema = z.object({
  page: pageSchema,
  status: z.enum(['recorded', 'reversed']).optional().catch(undefined),
  ecf: z.literal('missing').optional().catch(undefined),
});

const organizationsQuerySchema = z.object({
  page: pageSchema,
  q: z.string().trim().min(1).max(100).optional().catch(undefined),
});

/**
 * `/api/platform/billing/*`: the console's Billing section (BILLINGSOFT_ARCHITECTURE.md §4.6): the
 * price list, the charges BillingSoft makes its Organizations, and the settings that govern them.
 * Mounted inside the platform router, so only an operator's session reaches it.
 */
export function billingRouter({
  logger,
  now,
  charges,
  payments,
  collections,
  diagnostics,
  priceChanges,
  transfers,
  locks,
  reads,
  issuer,
}: BillingRouterDependencies): Router {
  const router = Router();
  const noStore = { 'Cache-Control': 'no-store' };

  router.get('/requests', async (_req, res) => {
    const body: BillingRequestsResponse = { requests: await reads.requests() };
    res.set(noStore).json(body);
  });

  // A transfer an Organization says it made: found in the bank and recorded, or rejected.
  router.post(
    '/transfers/:id/approve',
    validateBody(approveTransferRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { payment, charge } = await transfers.approve(
        String(req.params.id),
        req.body as ApproveTransferRequest,
        operator.email,
      );
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.transfer_approved',
          organizationId: payment.organizationId,
          details: {
            charge: charge.number,
            amount: payment.amount,
            ecf: payment.ecf?.encf ?? null,
          },
        },
        logger,
      );
      res.json(await paymentResponse(payment, charge));
    },
  );

  router.post(
    '/transfers/:id/reject',
    validateBody(rejectTransferRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { reason } = req.body as RejectTransferRequest;
      const rejected = await transfers.reject(String(req.params.id), reason, operator.email);
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.transfer_rejected',
          organizationId: rejected.organizationId,
          details: { amount: rejected.amount, reason },
        },
        logger,
      );
      res.status(204).end();
    },
  );

  router.get('/overview', async (_req, res) => {
    const body: BillingOverview = await reads.overview();
    res.set(noStore).json(body);
  });

  // ─── Plans ───────────────────────────────────────────────────────────────────

  router.get('/plans', async (_req, res) => {
    const body: BillingPlansResponse = billingPlansResponseSchema.parse({
      plans: await listPlans(),
    });
    res.set(noStore).json(body);
  });

  router.put('/plans/:plan', validateBody(setPlanPriceRequestSchema), async (req, res) => {
    const plan = pricedPlanIdSchema.safeParse(req.params.plan);
    if (!plan.success) throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');
    const { monthlyPrice } = req.body as SetPlanPriceRequest;
    const operator = await operatorOf(req);

    const { changed, previous } = await setPlanPrice(
      plan.data,
      monthlyPrice,
      operator.email,
      now(),
    );
    if (changed) {
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.plan_price_changed',
          details: { plan: plan.data, from: previous, to: monthlyPrice },
        },
        logger,
      );
    }
    const body: BillingPlansResponse = { plans: await listPlans() };
    res.json(body);
  });

  // ─── Price changes ───────────────────────────────────────────────────────────

  router.get('/price-changes', async (_req, res) => {
    const body: PriceChangesResponse = { changes: await priceChanges.list() };
    res.set(noStore).json(body);
  });

  router.post('/price-changes', validateBody(createPriceChangeRequestSchema), async (req, res) => {
    const request = req.body as CreatePriceChangeRequest;
    const operator = await operatorOf(req);
    const change = await priceChanges.schedule(request, operator.email);
    await recordPlatformAudit(
      {
        actorId: operator._id,
        action: 'billing.price_change_scheduled',
        details: { effectiveOn: request.effectiveOn, prices: request.prices },
      },
      logger,
    );
    res.status(201).json({ change });
  });

  router.delete('/price-changes/:id', async (req, res) => {
    const operator = await operatorOf(req);
    const change = await priceChanges.cancel(objectId(req.params.id));
    await recordPlatformAudit(
      {
        actorId: operator._id,
        action: 'billing.price_change_canceled',
        details: { effectiveOn: change.effectiveOn },
      },
      logger,
    );
    res.json({ change });
  });

  // ─── Settings ────────────────────────────────────────────────────────────────

  async function settingsResponse(): Promise<BillingSettingsResponse> {
    return { settings: await getBillingSettings(), issuer: (await issuer.resolve()).issuer };
  }

  router.get('/settings', async (_req, res) => {
    res.set(noStore).json(await settingsResponse());
  });

  router.put('/settings', validateBody(updateBillingSettingsRequestSchema), async (req, res) => {
    const operator = await operatorOf(req);
    const { changes } = await saveBillingSettings(req.body as UpdateBillingSettingsRequest);
    if (Object.keys(changes).length > 0) {
      await recordPlatformAudit(
        { actorId: operator._id, action: 'billing.settings_updated', details: changes },
        logger,
      );
    }
    res.json(await settingsResponse());
  });

  // ─── Charges ─────────────────────────────────────────────────────────────────

  router.get('/charges', async (req, res) => {
    const { page, ...filters } = parseQuery(chargesQuerySchema, req.query);
    const body: ChargeListResponse = await reads.listCharges(
      { ...filters, overdue: filters.overdue === 'true' },
      page,
    );
    res.set(noStore).json(body);
  });

  router.post('/charges/generate', validateBody(generateChargeRequestSchema), async (req, res) => {
    const { organizationId } = req.body as GenerateChargeRequest;
    const operator = await operatorOf(req);
    const organization = isValidObjectId(organizationId)
      ? await Organization.findById(organizationId)
      : null;
    if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');

    const result = await charges.generate(organization, {
      actor: `platform:${String(operator._id)}`,
      issuerId: await issuer.organizationId(),
    });
    if (result.created.length > 0) {
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.charge_generated',
          organizationId: organization._id,
          details: {
            numbers: result.created.map((charge) => charge.number),
            total: result.created.reduce((sum, charge) => sum + charge.total, 0),
          },
        },
        logger,
      );
    }
    const [charge] = result.latest ? await reads.chargesOf([result.latest.toObject()]) : [];
    const body: GenerateChargeResponse = {
      charge: charge ?? null,
      created: result.created.length > 0,
      ...(result.reason && { reason: result.reason }),
    };
    res.status(result.created.length > 0 ? 201 : 200).json(body);
  });

  router.post('/charges/run', async (req, res) => {
    const operator = await operatorOf(req);
    const summary: RunBillingResponse = await charges.run(
      `platform:${String(operator._id)}`,
      issuer.rnc,
    );
    if (summary.created > 0) {
      await recordPlatformAudit(
        { actorId: operator._id, action: 'billing.charge_generated', details: { ...summary } },
        logger,
      );
    }
    res.json(summary);
  });

  router.get('/charges/:id', async (req, res) => {
    const detail = await reads.charge(objectId(req.params.id));
    if (!detail) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
    const body: ChargeDetailResponse = detail;
    res.set(noStore).json(body);
  });

  router.post('/charges/:id/void', validateBody(voidChargeRequestSchema), async (req, res) => {
    const operator = await operatorOf(req);
    const voided = await charges.void(
      objectId(req.params.id),
      (req.body as VoidChargeRequest).reason,
      operator.email,
    );
    await recordPlatformAudit(
      {
        actorId: operator._id,
        action: 'billing.charge_voided',
        organizationId: voided.organizationId,
        details: { number: voided.number, reason: (req.body as VoidChargeRequest).reason },
      },
      logger,
    );
    res.json({ charge: (await reads.chargesOf([voided.toObject()]))[0] });
  });

  router.post('/charges/:id/notify', async (req, res) => {
    const charge = await BillingCharge.findById(objectId(req.params.id));
    if (!charge) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
    if (charge.status === 'void' || charge.status === 'refunded') {
      throw new AppError(409, 'CONFLICT', 'Este cobro está anulado o fue reembolsado.');
    }
    if (!(await charges.notify(charge))) {
      throw new AppError(
        409,
        'CONFLICT',
        'No se pudo enviar: la organización no tiene un correo al que enviarlo.',
      );
    }
    const notified = (await BillingCharge.findById(charge._id))!;
    res.json({ charge: (await reads.chargesOf([notified.toObject()]))[0] });
  });

  // ─── Card collection (HandyPay) ──────────────────────────────────────────────

  /** A link to pay one charge by card, emailed to the Organization unless the operator says not. */
  router.post('/charges/:id/pay-link', validateBody(payLinkRequestSchema), async (req, res) => {
    const operator = await operatorOf(req);
    const link = await collections.payLink(objectId(req.params.id));
    const emailed = (req.body as PayLinkRequest).email
      ? await collections.emailPayLink(link)
      : false;
    await recordPlatformAudit(
      {
        actorId: operator._id,
        action: 'billing.pay_link_sent',
        organizationId: link.organization._id,
        details: { number: link.charge.number, emailed },
      },
      logger,
    );
    const body: PayLinkResponse = { url: link.url, emailed };
    res.json(body);
  });

  router.get('/collections/events', async (_req, res) => {
    const events = await collections.problemEvents();
    const body: ProviderEventsResponse = {
      items: events.map((event) => ({
        id: String(event._id),
        eventId: event.eventId,
        type: event.type,
        status: event.status,
        ...(event.problem && { problem: event.problem }),
        attempts: event.attempts,
        receivedAt: event.receivedAt.toISOString(),
      })),
    };
    res.set(noStore).json(body);
  });

  router.post('/collections/events/:id/review', async (req, res) => {
    const operator = await operatorOf(req);
    const reviewed = await collections.reviewEvent(String(req.params.id), operator.email);
    if (!reviewed) throw new AppError(404, 'NOT_FOUND', 'El evento no existe o ya fue revisado.');
    await recordPlatformAudit(
      {
        actorId: operator._id,
        action: 'billing.collection_event_reviewed',
        details: { event: String(req.params.id) },
      },
      logger,
    );
    res.status(204).end();
  });

  router.get('/collections/diagnostics', async (_req, res) => {
    res.set(noStore).json(await diagnostics.run(() => collections.health()));
  });

  router.get('/collections/events/log', async (req, res) => {
    const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
    const before = text(req.query.before);
    res.set(noStore).json(
      await diagnostics.events({
        status: text(req.query.status),
        type: text(req.query.type),
        organizationId: text(req.query.organization),
        ...(before && !Number.isNaN(Date.parse(before)) && { before: new Date(before) }),
      }),
    );
  });

  router.get('/collections/subscriptions', async (_req, res) => {
    res.set(noStore).json(await diagnostics.subscriptions());
  });

  router.get('/collections/organizations/:id', async (req, res) => {
    res.set(noStore).json(await diagnostics.organization(String(req.params.id)));
  });

  router.get('/collections/health', async (_req, res) => {
    res.set(noStore).json(await collections.health());
  });

  // ─── Payments ────────────────────────────────────────────────────────────────

  /** A payment as it stands, with the charge it is against. */
  async function paymentResponse(payment: PaymentDocument, charge: ChargeDocument) {
    const [mapped] = await reads.paymentsOf([payment.toObject()]);
    const [mappedCharge] = await reads.chargesOf([charge.toObject()]);
    const body: PaymentResponse = { payment: mapped!, charge: mappedCharge! };
    return body;
  }

  const chargeOfPayment = async (payment: PaymentDocument) =>
    (await BillingCharge.findById(payment.chargeId))!;

  router.post(
    '/charges/:id/payments',
    validateBody(recordPaymentRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { payment, charge } = await payments.record(
        objectId(req.params.id),
        req.body as RecordPaymentRequest,
        operator.email,
      );
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.payment_recorded',
          organizationId: payment.organizationId,
          details: {
            charge: charge.number,
            amount: payment.amount,
            method: payment.method,
            ecf: payment.ecf?.encf ?? null,
          },
        },
        logger,
      );
      res.status(201).json(await paymentResponse(payment, charge));
    },
  );

  router.get('/payments', async (req, res) => {
    const { page, status, ecf } = parseQuery(paymentsQuerySchema, req.query);
    const body: PaymentListResponse = await reads.listPayments({ status, ecf }, page);
    res.set(noStore).json(body);
  });

  /** The payment `:id`, 404 if there is none. */
  async function paymentOf(id: unknown): Promise<PaymentDocument> {
    const payment = await BillingPayment.findById(objectId(id));
    if (!payment) throw new AppError(404, 'NOT_FOUND', 'Pago no encontrado.');
    return payment;
  }

  router.post('/payments/:id/ecf', async (req, res) => {
    const operator = await operatorOf(req);
    const payment = await payments.retryEcf(objectId(req.params.id), operator.email);
    res.json(await paymentResponse(payment, await chargeOfPayment(payment)));
  });

  router.post(
    '/payments/:id/reverse',
    validateBody(reversePaymentRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { reason } = req.body as ReversePaymentRequest;
      const payment = await payments.reverse(objectId(req.params.id), reason, operator.email);
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.payment_reversed',
          organizationId: payment.organizationId,
          details: {
            amount: payment.amount,
            reason,
            creditNote: payment.reversal?.creditNote?.encf ?? null,
          },
        },
        logger,
      );
      res.json(await paymentResponse(payment, await chargeOfPayment(payment)));
    },
  );

  /** The e-CF of the payment `:id`, 404 if it has none. */
  async function ecfOfPayment(id: unknown) {
    const document = await payments.ecfDocument(await paymentOf(id));
    if (!document) throw new AppError(404, 'NOT_FOUND', 'Este pago no tiene un e-CF.');
    return document;
  }

  router.get('/payments/:id/ecf/pdf', async (req, res) => {
    await sendDocumentPdf(res, await ecfOfPayment(req.params.id));
  });

  router.get('/payments/:id/ecf/xml', async (req, res) => {
    sendDocumentXml(res, await ecfOfPayment(req.params.id));
  });

  router.post('/payments/:id/ecf/email', async (req, res) => {
    const payment = await paymentOf(req.params.id);
    if (!(await payments.sendReceipt(payment._id))) {
      throw new AppError(
        409,
        'CONFLICT',
        'No se pudo enviar: el e-CF aún no está aceptado por la DGII, o la organización no tiene un correo al que enviarlo.',
      );
    }
    res.json(await paymentResponse(await paymentOf(req.params.id), await chargeOfPayment(payment)));
  });

  // ─── Organizations ───────────────────────────────────────────────────────────

  router.get('/organizations', async (req, res) => {
    const { page, q } = parseQuery(organizationsQuerySchema, req.query);
    const body: BillingOrganizationListResponse = await reads.listOrganizations(q, page);
    res.set(noStore).json(body);
  });

  router.patch(
    '/organizations/:id',
    validateBody(updateBillingOrganizationRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const changes = req.body as UpdateBillingOrganizationRequest;
      const organization = await Organization.findById(objectId(req.params.id));
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');

      const diff: Record<string, { from: unknown; to: unknown }> = {};
      if (changes.billingEmail !== undefined) {
        const from = organization.billing?.email ?? '';
        if (from !== changes.billingEmail) diff.billingEmail = { from, to: changes.billingEmail };
        organization.set('billing.email', changes.billingEmail || undefined);
      }
      if (changes.paused !== undefined) {
        const from = !!organization.billing?.paused;
        if (from !== changes.paused) diff.paused = { from, to: changes.paused };
        organization.set('billing.paused', changes.paused || undefined);
      }
      if (changes.manual !== undefined) {
        const from = !!organization.billing?.manual;
        if (from !== changes.manual) diff.manual = { from, to: changes.manual };
        organization.set('billing.manual', changes.manual || undefined);
      }
      if (Object.keys(diff).length > 0) {
        await organization.save();
        await recordPlatformAudit(
          {
            actorId: operator._id,
            action: 'organization.update',
            organizationId: organization._id,
            details: { billing: diff },
          },
          logger,
        );
      }
      res.json({ organization: (await reads.billingOrganizationsOf([organization]))[0] });
    },
  );

  /** An operator locks the Organization by hand, with what they found or agreed with it. */
  router.post(
    '/organizations/:id/lock',
    validateBody(lockOrganizationRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { note } = req.body as LockOrganizationRequest;
      const id = objectId(req.params.id);
      const locked = await locks.lock(id, operator.email, note);
      if (locked) {
        await recordPlatformAudit(
          {
            actorId: operator._id,
            action: 'billing.account_locked',
            organizationId: id,
            details: { note: note ?? null },
          },
          logger,
        );
      }
      const organization = (await Organization.findById(id))!;
      res.json({ organization: (await reads.billingOrganizationsOf([organization]))[0] });
    },
  );

  /** An operator lifts the lock they put on it. */
  router.delete('/organizations/:id/lock', async (req, res) => {
    const operator = await operatorOf(req);
    const id = objectId(req.params.id);
    if (await locks.unlock(id)) {
      await recordPlatformAudit(
        { actorId: operator._id, action: 'billing.account_unlocked', organizationId: id },
        logger,
      );
    }
    const organization = (await Organization.findById(id))!;
    res.json({ organization: (await reads.billingOrganizationsOf([organization]))[0] });
  });

  /**
   * Gives an Organization time it did not pay for: its paid term is extended by `days`, from today
   * or from the day it ends, whichever is later. For a courtesy, a payment that came some other way,
   * or a mistake made right; kept with the reason.
   */
  router.post(
    '/organizations/:id/grant',
    validateBody(grantTermRequestSchema),
    async (req, res) => {
      const operator = await operatorOf(req);
      const { days, reason } = req.body as GrantTermRequest;
      const organization = await Organization.findById(objectId(req.params.id));
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      if (!isPrepaid(organization, await issuer.organizationId())) {
        throw new AppError(
          409,
          'CONFLICT',
          'Esta organización no se cobra por adelantado: no tiene un periodo pagado que extender.',
        );
      }
      const today = dominicanMidnight(dominicanDate(now()));
      const from =
        organization.term && organization.term.paidThrough > today
          ? organization.term.paidThrough
          : today;
      const paidThrough = dominicanMidnight(addDays(dominicanDate(from), days));
      organization.set('term', {
        anchorAt: organization.term?.anchorAt ?? today,
        periodMonths: organization.term?.periodMonths ?? 1,
        periods: organization.term?.periods ?? 1,
        paidThrough,
      });
      await organization.save();
      await recordPlatformAudit(
        {
          actorId: operator._id,
          action: 'billing.term_granted',
          organizationId: organization._id,
          details: { days, reason, paidThrough: paidThrough.toISOString() },
        },
        logger,
      );
      res.json({ organization: (await reads.billingOrganizationsOf([organization]))[0] });
    },
  );

  return router;
}
