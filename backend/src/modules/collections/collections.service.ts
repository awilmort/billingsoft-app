import {
  PAST_DUE_GRACE_DAYS,
  overageAmountOf,
  overageUnitPriceOf,
  pricedPlanOf,
  termsOf,
  REPLACEABLE_CHARGE_KINDS,
  type CheckoutQuoteResponse,
  type CollectionHealth,
  type BillingTax,
  type BillingInterval,
  type CollectionIneligibleReason,
  type PlanId,
  type MandateStatus,
  type PackQuoteResponse,
  type PaymentMethodResponse,
  type StartCheckoutRequest,
} from '@billingsoft/shared';
import mongoose, { Types, type HydratedDocument } from 'mongoose';
import { addDays, addMonths, dominicanDate, dominicanPeriod } from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { takeBackCardCharge } from '../billing/cardGrants';
import { BillingCharge } from '../billing/billingCharge.model';
import { BillingPayment } from '../billing/billingPayment.model';
import { chargeTotals, fromCents, pesos, periodLabelEs, toCents } from '../billing/chargeMath';
import { nextSequence } from '../billing/counter.model';
import type { IssuerResolver } from '../billing/issuer';
import type { Payments } from '../billing/payments.service';
import { currentPrices, pricesOf } from '../billing/planPrices';
import { scheduledPriceChange } from '../billing/priceChange.model';
import { billingRecipient } from '../billing/recipient';
import { releaseOverdueLock } from '../billing/locks';
import { createOperatorAlert } from '../billing/operatorAlert';
import { getBillingSettings } from '../billing/settings';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { FREE_PLAN_MESSAGE, isFreePlan } from '../subscriptions/billing';
import {
  accessOf,
  coversPeriod,
  graceEnd,
  lastPeriodStart,
  termAfterPayment,
} from '../subscriptions/entitlement';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { cardFeeOn, cardQuote } from './cardPricing';
import { planCheckout } from './checkoutPlan';
import { CollectionMandate, type CollectionMandateAttributes } from './collectionMandate.model';
import {
  eventEnvelopeSchema,
  EVENT_SOURCE,
  readEvent,
  SOURCE_METADATA,
  sourceOf,
  type EventEnvelope,
  type Fact,
} from './events';
import { keyMode } from './handypay.client';
import { PackOrder } from './packOrder.model';
import { ProviderEventModel, type ProviderEventAttributes } from './providerEvent.model';
import { ProviderError, type CollectionProvider, type ProviderSubscription } from './provider';

export type MandateDocument = HydratedDocument<CollectionMandateAttributes>;
export type ProviderEventDocument = HydratedDocument<ProviderEventAttributes>;

/** HandyPay bills in the currency BillingSoft charges in. */
const CURRENCY = 'dop';
/** How long an event waits for what it depends on (its subscription) before it needs a person. */
const WAIT_FOR_CHARGE_MS = 3 * 24 * 60 * 60_000;
const WAIT_PAUSE_MS = 2 * 60_000;
/** An event whose application keeps raising is retried this many times, with a growing pause. */
const MAX_ATTEMPTS = 8;
const DAY_MS = 24 * 60 * 60_000;
/**
 * HandyPay calls a subscription `active` when its new period begins, an hour or two before it tries
 * the card, and sends nothing when the card is charged: one still `active` this long into its
 * period was charged.
 */
export const RENEWAL_CHARGED_AFTER_MS = 6 * 60 * 60_000;
/** Why an event of another product on the shared HandyPay account was set aside. */
export const FOREIGN_PROBLEM =
  'No es de BillingSoft: otro producto de la misma cuenta de HandyPay.';
/** How long a delivery's answer waits for the event to be applied: HandyPay gives up at ten seconds. */
const INLINE_BUDGET_MS = 6_000;

export interface CollectionsDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  /** Absent when HandyPay is off here (`HANDYPAY_ENABLED`): nothing about cards is offered. */
  provider?: CollectionProvider;
  /** The API key's prefix tells sandbox from live; only the mode is kept, never the key. */
  apiKeyMode?: 'test' | 'live';
  payments: Pick<Payments, 'record' | 'reverse'>;
  issuer: Pick<IssuerResolver, 'organizationId'>;
}

type Outcome =
  | { result: 'processed' }
  | { result: 'ignored'; problem?: string; foreign?: true }
  /** Waits for something that has not happened yet, up to `WAIT_FOR_CHARGE_MS` after arrival. */
  | { result: 'wait'; problem: string }
  /** Cannot be placed: a person must look at it. */
  | { result: 'unmatched'; problem: string };

const isDuplicateKey = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;

/**
 * Card collection through HandyPay (docs/HANDYPAY_INTEGRATION_PLAN.md): the card an Organization
 * keeps on file, paying one charge with a link, and applying what HandyPay tells BillingSoft by
 * webhook. BillingSoft stays the source of truth for what is owed: HandyPay's money is applied to
 * charges through the one door every payment uses (`payments.record`), so the e-CF, the receipt and
 * the reversal are the ones manual payments have. A payment that cannot be placed is kept, never
 * dropped, and shown to an operator.
 */
export function createCollections({
  logger,
  now,
  emailSender,
  appOrigin,
  provider,
  apiKeyMode,
  payments,
  issuer,
}: CollectionsDependencies) {
  const enabled = () => !!provider;

  function requireProvider(): CollectionProvider {
    if (!provider) {
      throw new AppError(409, 'CONFLICT', 'El pago con tarjeta no está disponible por ahora.');
    }
    return provider;
  }

  /** A processor failure as the API reports it: the Organization can try again, nothing is lost. */
  function providerFailure(err: unknown, what: string): never {
    if (err instanceof AppError) throw err;
    logger.error(
      {
        err:
          err instanceof ProviderError
            ? { status: err.status, code: err.code, requestId: err.requestId }
            : err,
      },
      `HandyPay failed: ${what}`,
    );
    throw new AppError(
      502,
      'INTERNAL_ERROR',
      'No pudimos comunicarnos con el procesador de pagos. Intente de nuevo en unos minutos.',
    );
  }

  const alertOperators = createOperatorAlert({ emailSender, appOrigin, logger });

  async function emailOrganization(
    organization: OrganizationDocument,
    subject: string,
    content: { heading: string; paragraphs: string[]; action?: { label: string; url: string } },
  ): Promise<boolean> {
    const to = await billingRecipient(organization);
    if (!to) return false;
    try {
      await emailSender.send(
        brandedEmail(to, subject, { preheader: subject, ...content }, appOrigin),
      );
      return true;
    } catch (err) {
      logger.warn(
        { err, organization: String(organization._id) },
        'Could not email a collections notice',
      );
      return false;
    }
  }

  const subscriptionPage = (query = '') => `${appOrigin}/suscripcion${query}`;

  // ─── Who may pay by card ──────────────────────────────────────────────────────

  async function ineligibleReason(
    organization: OrganizationDocument,
  ): Promise<CollectionIneligibleReason | null> {
    const issuerId = await issuer.organizationId();
    if (issuerId && String(organization._id) === issuerId) return 'issuer';
    if (organization.partnerId) return 'partner_customer';
    if (organization.plan === 'partner') return 'partner';
    if (!pricedPlanOf(organization.plan)) return 'custom';
    if (organization.billing?.paused) return 'paused';
    return null;
  }

  async function findOrganization(id: Types.ObjectId): Promise<OrganizationDocument> {
    const organization = await Organization.findById(id);
    if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
    return organization;
  }

  async function requireEligible(organization: OrganizationDocument): Promise<void> {
    if (await ineligibleReason(organization)) {
      throw new AppError(
        409,
        'CONFLICT',
        'Su organización no se cobra con tarjeta: su plan lo gestiona BillingSoft o su proveedor.',
      );
    }
  }

  const liveOrPendingMandate = (organizationId: Types.ObjectId) =>
    CollectionMandate.exists({
      organizationId,
      status: { $in: ['pending', 'active', 'past_due'] },
    });

  /** The mandate in force (active or past due), or the one waiting for the card, if any. */
  const liveMandate = (organizationId: Types.ObjectId) =>
    CollectionMandate.findOne({ organizationId, status: { $in: ['active', 'past_due'] } });

  async function settings() {
    const { tax, cardFeePercent, cardFeeFixed } = await getBillingSettings();
    return { tax, cardFee: { percent: cardFeePercent, fixed: cardFeeFixed } };
  }

  // ─── The subscription ─────────────────────────────────────────────────────────

  async function status(organizationId: Types.ObjectId): Promise<PaymentMethodResponse> {
    if (!enabled()) return { enabled: false, ineligible: null, mandate: null };
    const organization = await findOrganization(organizationId);
    const ineligible = await ineligibleReason(organization);
    const mandate =
      (await liveMandate(organizationId)) ??
      (await CollectionMandate.findOne({ organizationId, status: 'pending' }));
    if (!mandate) return { enabled: true, ineligible, mandate: null };
    return {
      enabled: true,
      ineligible,
      mandate: {
        status: mandate.status,
        billingInterval: mandate.billingInterval,
        amount: mandate.amount,
        since: mandate.createdAt.toISOString(),
        ...(mandate.pastDueSince && { pastDueSince: mandate.pastDueSince.toISOString() }),
      },
    };
  }

  /** The checkout a request comes to: its price list, price change (if it confirms one) and terms. */
  async function checkoutFor(
    organization: OrganizationDocument,
    request: Pick<StartCheckoutRequest, 'plan' | 'billingInterval' | 'priceChange'>,
  ) {
    const change = request.priceChange ? await scheduledPriceChange() : null;
    if (request.priceChange && !change) {
      throw new AppError(409, 'CONFLICT', 'No hay un cambio de precio pendiente de confirmar.');
    }
    const plan = planCheckout(
      organization,
      {
        ...(request.plan && { plan: request.plan }),
        ...(request.billingInterval && { billingInterval: request.billingInterval }),
        priceChange: change && { id: String(change._id), prices: pricesOf(change.prices) },
      },
      await settings(),
      await currentPrices(),
      now(),
    );
    if (!plan) throw new AppError(409, 'CONFLICT', FREE_PLAN_MESSAGE);
    return { plan, change };
  }

  /** What subscribing costs, and when it renews: shown before the Organization commits. */
  async function quote(
    organizationId: Types.ObjectId,
    request: Pick<StartCheckoutRequest, 'plan' | 'billingInterval' | 'priceChange'>,
  ): Promise<CheckoutQuoteResponse> {
    const organization = await findOrganization(organizationId);
    await requireEligible(organization);
    const { plan, change } = await checkoutFor(organization, request);
    return {
      plan: plan.plan,
      billingInterval: plan.billingInterval,
      quote: plan.quote,
      firstChargeOn: plan.firstChargeOn,
      chargedNow: plan.trialDays === 0,
      renewalDay: plan.renewalDay,
      priceChange: plan.continuesTerm && change ? { effectiveOn: change.effectiveOn } : null,
    };
  }

  /**
   * Sends the Organization to HandyPay to subscribe: the card is charged now, the full price of the
   * plan and its interval (nothing is prorated), and again on the same day of every month or year.
   * Changing plan is subscribing to the other one: it is charged now and its term begins now.
   */
  async function startCheckout(
    organizationId: Types.ObjectId,
    by: string,
    request: Pick<StartCheckoutRequest, 'plan' | 'billingInterval' | 'priceChange'> = {},
  ): Promise<{ url: string }> {
    const processor = requireProvider();
    const organization = await findOrganization(organizationId);
    await requireEligible(organization);
    const { plan, change } = await checkoutFor(organization, request);

    const newTerms = termsOf(plan.plan);
    const users = await OrganizationMembership.countDocuments({ organizationId, isActive: true });
    if (newTerms && users > newTerms.users) {
      throw new AppError(
        409,
        'CONFLICT',
        `Tiene ${users} usuarios activos y el plan elegido incluye ${newTerms.users}. Desactive usuarios antes de cambiar.`,
      );
    }

    await requireNotCharging(organizationId);
    const current = await liveMandate(organizationId);
    const running = !!organization.term && organization.term.paidThrough > now();
    if (
      current?.status === 'active' &&
      running &&
      !request.priceChange &&
      current.snapshot.plan === plan.plan &&
      current.billingInterval === plan.billingInterval
    ) {
      throw new AppError(409, 'CONFLICT', 'Ya tiene una suscripción activa con tarjeta.');
    }

    const to = await billingRecipient(organization);
    const mandateId = new Types.ObjectId();
    let session;
    try {
      session = await processor.createSubscriptionCheckout({
        amountCents: toCents(plan.quote.total),
        currency: CURRENCY,
        interval: plan.interval,
        name: `Suscripción BillingSoft — plan ${plan.plan}`.slice(0, 120),
        ...(to && { customerEmail: to }),
        ...(plan.trialDays > 0 && { trialPeriodDays: plan.trialDays }),
        metadata: {
          ...SOURCE_METADATA,
          organizationId: String(organizationId),
          mandateId: String(mandateId),
          kind: 'subscription',
        },
        successUrl: subscriptionPage('?tarjeta=ok'),
        cancelUrl: subscriptionPage('?tarjeta=cancelado'),
      });
    } catch (err) {
      return providerFailure(err, 'create the subscription checkout');
    }

    // A checkout left unfinished is replaced by this one.
    await CollectionMandate.updateMany(
      { organizationId, status: 'pending' },
      { $set: { status: 'canceled', canceledAt: now() } },
    );
    await CollectionMandate.create({
      _id: mandateId,
      organizationId,
      status: 'pending',
      checkoutSessionId: session.id,
      amount: plan.quote.total,
      billingInterval: plan.billingInterval,
      snapshot: plan.snapshot,
      continuesTerm: plan.continuesTerm,
      createdBy: by,
    });
    logger.info(
      {
        audit: 'collection.checkout_started',
        organization: String(organizationId),
        actor: by,
        plan: plan.plan,
        interval: plan.billingInterval,
        priceChange: change ? String(change._id) : undefined,
      },
      'Card collection',
    );
    return { url: session.url };
  }

  /** HandyPay's page for the customer to update the card, see invoices or cancel. */
  async function portal(organizationId: Types.ObjectId): Promise<{ url: string }> {
    const processor = requireProvider();
    const mandate = await liveMandate(organizationId);
    if (!mandate?.hpSubscriptionId) {
      throw new AppError(404, 'NOT_FOUND', 'No hay una tarjeta registrada.');
    }
    try {
      return await processor.createPortalSession(mandate.hpSubscriptionId, subscriptionPage());
    } catch (err) {
      return providerFailure(err, 'create the portal session');
    }
  }

  /** The last day a term is paid for, as people say it (`DD/MM/YYYY`). */
  const lastDayOf = (term: { paidThrough: Date }) =>
    dmy(addDays(dominicanDate(term.paidThrough), -1));

  /** Retires the renewal charges still waiting to be paid: what they ask for is no longer owed. */
  const voidRenewalCharges = (organizationId: Types.ObjectId, reason: string) =>
    BillingCharge.updateMany(
      {
        organizationId,
        kind: 'subscription',
        status: 'open',
        fulfilledAt: { $exists: false },
        externalKey: { $regex: /^renewal:/ },
      },
      [
        {
          $set: {
            status: 'void',
            isCurrent: false,
            voidedAt: now(),
            voidReason: reason.slice(0, 500),
            // Frees the key: the same term can be asked for again if the Organization resumes.
            externalKey: { $concat: ['void:', { $toString: '$_id' }, ':', '$externalKey'] },
          },
        },
      ],
      { updatePipeline: true },
    );

  /** Ends the card subscriptions at HandyPay (one already gone there is as good as ended). */
  async function endMandates(organizationId: Types.ObjectId): Promise<number> {
    await requireNotCharging(organizationId);
    const mandates = await CollectionMandate.find({
      organizationId,
      status: { $in: ['pending', 'active', 'past_due'] },
    });
    if (mandates.length > 0) {
      const processor = requireProvider();
      for (const mandate of mandates) {
        if (mandate.hpSubscriptionId) {
          try {
            await processor.cancelSubscription(mandate.hpSubscriptionId);
          } catch (err) {
            if (!(err instanceof ProviderError && err.status === 404)) {
              return providerFailure(err, 'cancel the subscription');
            }
          }
        }
        await CollectionMandate.updateOne(
          { _id: mandate._id },
          { $set: { status: 'canceled', canceledAt: now() } },
        );
      }
    }
    return mandates.length;
  }

  /**
   * Stops the automatic charge, not the subscription: the card is taken off and the Organization
   * stays subscribed to the end of the term it paid, and after it, so long as it pays. Nothing
   * charges it by itself any more, so each renewal is asked for with a payment link, emailed ahead
   * of time (`renewals`); one that goes unpaid ends in the same grace and lock as a card that
   * failed. Like the primary payment method of other systems, it is never silently dropped:
   * what it does is said before and after.
   */
  async function stopAutoCharge(organizationId: Types.ObjectId, by: string): Promise<void> {
    requireProvider();
    const organization = await findOrganization(organizationId);
    if ((await endMandates(organizationId)) === 0) {
      throw new AppError(404, 'NOT_FOUND', 'No hay una tarjeta registrada.');
    }
    logger.info(
      { audit: 'collection.auto_charge_stopped', organization: String(organizationId), actor: by },
      'Card collection',
    );
    const term = organization.term;
    if (!term) return;
    await emailOrganization(organization, 'Desactivó el cobro automático de BillingSoft', {
      heading: 'El cobro automático está desactivado',
      paragraphs: [
        `Quitamos la tarjeta de la suscripción de ${organization.razonSocial}. Su plan sigue activo y pagado hasta el ${lastDayOf(term)}.`,
        `Como ya nada se cobra solo, antes del ${dmy(dominicanDate(term.paidThrough))} le enviaremos un enlace para pagar la renovación. Si no se paga, BillingSoft dejará de emitir comprobantes ${PAST_DUE_GRACE_DAYS} días después de esa fecha. Sus documentos y sus datos seguirán disponibles.`,
        'Si lo que quiere es dejar BillingSoft, cancele su suscripción: así no se le cobra más.',
      ],
      action: { label: 'Ver mi suscripción', url: subscriptionPage() },
    });
  }

  /**
   * The Organization cancels its subscription: it keeps what it paid for to the day its term
   * ends (no refund, and what it bought stays for when it returns), is never charged again, and
   * then stops, with no grace (that is for a renewal that failed). Whatever charges it is ended: its
   * card at HandyPay and any renewal still asked for. It can change its mind until the term ends
   * (`resume`). Said when it does it, with the date, and emailed (`by` a person, not a job).
   */
  async function cancel(organizationId: Types.ObjectId, by: string): Promise<void> {
    const organization = await findOrganization(organizationId);
    const term = organization.term;
    const live = await CollectionMandate.exists({
      organizationId,
      status: { $in: ['pending', 'active', 'past_due'] },
    });
    if (!live && (!term || term.paidThrough <= now())) {
      throw new AppError(409, 'CONFLICT', 'No hay una suscripción pagada que cancelar.');
    }
    if (term?.canceledAt && !live) {
      throw new AppError(409, 'CONFLICT', 'Su suscripción ya está cancelada.');
    }
    await endMandates(organizationId);
    // What it paid for keeps working to the day it ends, and then it stops.
    await Organization.updateOne(
      { _id: organizationId, term: { $exists: true } },
      { $set: { 'term.canceledAt': now() } },
    );
    await voidRenewalCharges(organizationId, `Suscripción cancelada (${by})`);
    logger.info(
      { audit: 'collection.canceled', organization: String(organizationId), actor: by },
      'Card collection',
    );
    if (term && by.startsWith('user:')) {
      const ends = term.paidThrough > now();
      await emailOrganization(organization, 'Canceló su suscripción a BillingSoft', {
        heading: 'Su suscripción está cancelada',
        paragraphs: [
          ends
            ? `${organization.razonSocial} puede seguir emitiendo comprobantes hasta el ${lastDayOf(term)}, el último día del período que ya pagó. Después, BillingSoft dejará de emitir para su organización.`
            : `BillingSoft dejó de emitir comprobantes para ${organization.razonSocial}.`,
          'No se le cobrará más y no se reembolsa lo ya pagado. Sus documentos y sus datos siguen disponibles.',
          ends
            ? 'Si cambia de opinión, puede reanudar su suscripción desde su panel hasta esa fecha.'
            : 'Si cambia de opinión, puede suscribirse de nuevo desde su panel.',
        ],
        action: { label: 'Ver mi suscripción', url: subscriptionPage() },
      });
    }
  }

  /**
   * A partner pays for the Organization from now on: whatever charged it here is ended, and it keeps
   * the term it paid. Nothing to end is fine.
   */
  async function handToPartner(organizationId: Types.ObjectId): Promise<void> {
    await endMandates(organizationId);
    await voidRenewalCharges(organizationId, 'Su proveedor paga su plan');
  }

  /**
   * The Organization takes back its cancellation while the term it paid still runs: it stays
   * subscribed and its renewal is asked for as before (by card if it has one, else by payment link).
   */
  async function resume(organizationId: Types.ObjectId, by: string): Promise<void> {
    const resumed = await Organization.findOneAndUpdate(
      {
        _id: organizationId,
        'term.canceledAt': { $exists: true },
        'term.paidThrough': { $gt: now() },
      },
      { $unset: { 'term.canceledAt': 1 } },
    );
    if (!resumed) {
      throw new AppError(
        409,
        'CONFLICT',
        'Su suscripción no está cancelada, o su período ya terminó: suscríbase de nuevo.',
      );
    }
    logger.info(
      { audit: 'collection.resumed', organization: String(organizationId), actor: by },
      'Card collection',
    );
  }

  // ─── Buying transactions ──────────────────────────────────────────────────────

  /** What `quantity` more transactions cost an Organization: its plan's price for one, ×3, and the card fee. */
  async function packQuote(
    organizationId: Types.ObjectId,
    quantity: number,
  ): Promise<PackQuoteResponse & { organization: OrganizationDocument; tax: BillingTax }> {
    const organization = await findOrganization(organizationId);
    await requireEligible(organization);
    const priced = pricedPlanOf(organization.plan);
    if (!priced)
      throw new AppError(409, 'CONFLICT', 'Su plan no admite transacciones adicionales.');
    const prices = await currentPrices();
    const { status: access } = accessOf(organization, now(), isFreePlan(organization, prices));
    if (access === 'trial' || access === 'locked') {
      throw new AppError(
        409,
        'CONFLICT',
        'Suscríbase a un plan para comprar transacciones adicionales.',
      );
    }
    const mandate = await liveMandate(organizationId);
    const monthlyPrice = mandate?.snapshot.monthlyPrice ?? prices[priced];
    const unitPrice = overageUnitPriceOf(priced, monthlyPrice);
    const { tax, cardFee } = await settings();
    return {
      organization,
      tax,
      quantity,
      unitPrice,
      quote: cardQuote(
        {
          kind: 'pack',
          description: `${quantity} transacciones adicionales BillingSoft × ${pesos(unitPrice)}`,
          amount: overageAmountOf(priced, quantity, monthlyPrice),
        },
        tax,
        cardFee,
      ),
    };
  }

  /** Sends the Organization to pay for transactions; they are granted when the payment arrives. */
  async function buyPack(
    organizationId: Types.ObjectId,
    quantity: number,
    by: string,
  ): Promise<{ url: string }> {
    const processor = requireProvider();
    const {
      organization,
      quote: priced,
      unitPrice,
      tax,
    } = await packQuote(organizationId, quantity);
    const to = await billingRecipient(organization);
    const orderId = new Types.ObjectId();
    let session;
    try {
      session = await processor.createPaymentCheckout({
        amountCents: toCents(priced.total),
        currency: CURRENCY,
        name: `${quantity} transacciones adicionales — BillingSoft`.slice(0, 120),
        ...(to && { customerEmail: to }),
        metadata: {
          ...SOURCE_METADATA,
          organizationId: String(organizationId),
          orderId: String(orderId),
          kind: 'pack',
        },
        successUrl: subscriptionPage(`?transacciones=ok&orden=${String(orderId)}`),
        cancelUrl: subscriptionPage('?transacciones=cancelado'),
      });
    } catch (err) {
      return providerFailure(err, 'create the pack payment');
    }
    await PackOrder.create({
      _id: orderId,
      organizationId,
      quantity,
      unitPrice,
      tax,
      lines: priced.lines.filter((line) => line.kind !== 'plan') as never,
      subtotal: priced.subtotal,
      itbis: priced.itbis,
      total: priced.total,
      checkoutSessionId: session.id,
      createdBy: by,
    });
    logger.info(
      {
        audit: 'collection.pack_requested',
        organization: String(organizationId),
        actor: by,
        quantity,
      },
      'Card collection',
    );
    return { url: session.url };
  }

  // ─── Paying one charge by card ────────────────────────────────────────────────

  /**
   * A HandyPay link to pay what is owed on `chargeId`, by card. The amount is the balance now plus
   * the card's fee, which the customer pays (a transfer pays none); the charge id and the fee
   * travel with the payment, so the money lands on this charge and no other, and the e-CF is for
   * exactly what the card was charged. `organizationId` limits it to an Organization's own charge
   * (404 for another's, like any resource of another Organization).
   */
  async function payLink(
    chargeId: Types.ObjectId,
    organizationId?: Types.ObjectId,
  ): Promise<{
    url: string;
    organization: OrganizationDocument;
    charge: HydratedDocument<{ number: string; period: string; balance: number }>;
    /** What the card is charged, and the part of it that is the fee. */
    card: { total: number; fee: number };
  }> {
    const processor = requireProvider();
    const charge = await BillingCharge.findById(chargeId);
    if (!charge || (organizationId && !charge.organizationId.equals(organizationId))) {
      throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
    }
    if (charge.status === 'void') throw new AppError(409, 'CONFLICT', 'Este cobro está anulado.');
    if (charge.status === 'refunded') {
      throw new AppError(409, 'CONFLICT', 'Este cobro fue reembolsado.');
    }
    if (charge.status === 'paid' || charge.balance <= 0) {
      throw new AppError(409, 'CONFLICT', 'Este cobro ya está pagado.');
    }
    const organization = await findOrganization(charge.organizationId);
    const to = await billingRecipient(organization);
    const fee = cardFeeOn(charge, (await settings()).cardFee);
    const total = fromCents(toCents(charge.balance) + toCents(fee.gross));
    try {
      const session = await processor.createPaymentCheckout({
        amountCents: toCents(total),
        currency: CURRENCY,
        name: `Cobro ${charge.number} — ${periodLabelEs(charge.period)}`.slice(0, 120),
        ...(to && { customerEmail: to }),
        metadata: {
          ...SOURCE_METADATA,
          chargeId: String(charge._id),
          organizationId: String(charge.organizationId),
          kind: 'charge',
          ...(fee.gross > 0 && {
            cardFeeNetCents: String(toCents(fee.net)),
            cardFeeGrossCents: String(toCents(fee.gross)),
          }),
        },
        successUrl: subscriptionPage('?pago=ok'),
        cancelUrl: subscriptionPage('?pago=cancelado'),
      });
      return {
        url: session.url,
        organization,
        charge,
        card: { total, fee: fee.gross },
      };
    } catch (err) {
      return providerFailure(err, 'create a payment link');
    }
  }

  /** Emails a pay link to the Organization the charge is for. */
  async function emailPayLink(link: Awaited<ReturnType<typeof payLink>>): Promise<boolean> {
    return emailOrganization(
      link.organization,
      `Pague su cobro ${link.charge.number} con tarjeta`,
      {
        heading: 'Pague su cobro con tarjeta',
        paragraphs: [
          `Su cobro ${link.charge.number} (${periodLabelEs(link.charge.period)}) tiene un saldo de ${pesos(link.charge.balance)}.`,
          'Puede pagarlo ahora con tarjeta, de forma segura, desde el enlace de abajo. Al recibir el pago le enviamos su comprobante fiscal.',
          ...(link.card.fee > 0
            ? [
                `Con tarjeta se paga ${pesos(link.card.total)}: el saldo más ${pesos(link.card.fee)} de cargo por procesamiento del pago, que va en su comprobante. Por transferencia se paga solo el saldo.`,
              ]
            : []),
        ],
        action: { label: 'Pagar con tarjeta', url: link.url },
      },
    );
  }

  // ─── Applying what HandyPay says ──────────────────────────────────────────────

  /**
   * The mandate a HandyPay subscription belongs to. An invoice can arrive before the checkout's own
   * event, so when the subscription is not known yet HandyPay is asked whose it is (the mandate's
   * id travels in the subscription's metadata) rather than the first payment waiting for a retry.
   */
  async function mandateFor(fact: {
    subscriptionId?: string;
    organizationId?: string;
  }): Promise<MandateDocument | null> {
    if (fact.subscriptionId) {
      const found = await CollectionMandate.findOne({ hpSubscriptionId: fact.subscriptionId });
      if (found) return found;
      if (provider) {
        // HandyPay not knowing it either is a subscription that is not ours to place yet.
        const subscription = await provider
          .getSubscription(fact.subscriptionId)
          .catch((err: unknown) => {
            if (err instanceof ProviderError && err.status === 404) return null;
            throw err;
          });
        const id = subscription?.metadata.mandateId;
        if (!subscription) return null;
        if (id && Types.ObjectId.isValid(id)) {
          const pending = await CollectionMandate.findById(id);
          const owner = subscription.metadata.organizationId;
          if (pending && (!owner || owner === String(pending.organizationId))) return pending;
        }
      }
    }
    return null;
  }

  async function recordPayment(
    charge: HydratedDocument<{ _id: Types.ObjectId; balance: number }>,
    payment: {
      paymentRef: string;
      invoiceRef?: string;
      amountCents: number;
      paidAt: Date;
      /** What the card was charged beyond the balance: the fee its pay link carried. */
      cardFee?: { netCents: number; grossCents: number };
    },
  ): Promise<Outcome> {
    if (
      await BillingPayment.exists({
        $or: [
          { 'provider.paymentRef': payment.paymentRef },
          ...(payment.invoiceRef ? [{ 'provider.invoiceRef': payment.invoiceRef }] : []),
        ],
      })
    ) {
      return { result: 'processed' };
    }
    const { cardFee } = payment;
    if (cardFee && cardFee.netCents > cardFee.grossCents) {
      return { result: 'unmatched', problem: 'El cargo por tarjeta del pago no es válido.' };
    }
    // The fee is the processor's: what pays the charge is what the card was charged less it.
    const amount = fromCents(payment.amountCents - (cardFee?.grossCents ?? 0));
    if (toCents(amount) > toCents(charge.balance)) {
      return {
        result: 'unmatched',
        problem: `El pago de ${pesos(amount)} excede el saldo del cobro (${pesos(charge.balance)}).`,
      };
    }
    try {
      await payments.record(
        charge._id,
        {
          amount,
          paidAt: payment.paidAt.toISOString(),
          method: 'card',
          reference: payment.paymentRef.slice(0, 100),
        },
        'handypay',
        'handypay',
        {
          name: 'handypay',
          paymentRef: payment.paymentRef,
          ...(payment.invoiceRef && { invoiceRef: payment.invoiceRef }),
        },
        cardFee && { net: fromCents(cardFee.netCents), gross: fromCents(cardFee.grossCents) },
      );
      return { result: 'processed' };
    } catch (err) {
      // The same payment arrived twice at once: the other one recorded it.
      if (isDuplicateKey(err)) return { result: 'processed' };
      if (err instanceof AppError && err.status === 409) {
        return { result: 'unmatched', problem: err.message };
      }
      throw err;
    }
  }

  /**
   * A charge paid with its link: the payment is recorded, and a renewal's term is extended (once,
   * whichever of HandyPay's events about the payment arrives first).
   */
  async function payByLink(
    charge: HydratedDocument<{
      _id: Types.ObjectId;
      balance: number;
      kind?: string | null;
      term?: unknown;
    }>,
    payment: Parameters<typeof recordPayment>[1],
  ): Promise<Outcome> {
    const outcome = await recordPayment(charge, payment);
    if (outcome.result === 'processed' && charge.kind === 'subscription' && charge.term) {
      await fulfilTerm(charge._id, null, payment.paidAt);
    }
    return outcome;
  }

  // ─── Card payments become charges, terms and packs ────────────────────────────

  interface CardPayment {
    paymentRef: string;
    invoiceRef?: string;
    amountCents: number;
    paidAt: Date;
  }

  /** Whether the term `mandate` pays already includes the period HandyPay began at `periodStart`. */
  async function isRecorded(mandate: MandateDocument, periodStart: Date): Promise<boolean> {
    if (mandate.paidPeriods === 0) return false;
    const organization = await Organization.findById(mandate.organizationId).select('term');
    return coversPeriod(organization?.term, periodStart);
  }

  /** Whether HandyPay is in a period it charges, or charged, that is not recorded yet. */
  const isOwed = async (
    mandate: MandateDocument,
    { status, currentPeriodStart }: ProviderSubscription,
  ): Promise<boolean> =>
    status === 'active' && !!currentPeriodStart && !(await isRecorded(mandate, currentPeriodStart));

  /** Names the period of `mandate` that began at `periodStart`, whoever reports its payment. */
  const periodRef = (mandate: MandateDocument, periodStart: Date) =>
    `${String(mandate._id)}:${Math.floor(periodStart.getTime() / 1000)}`;

  const dmy = (date: string) => date.split('-').reverse().join('/');

  /**
   * The charge a card payment pays, made when the payment arrives (nothing is owed before): its
   * lines are exactly what the customer was shown, its total exactly what the card was charged, so
   * the e-CF issued for it is for that amount. `externalKey` names the payment: a second delivery of
   * it finds the charge it made.
   */
  async function createCardCharge(input: {
    organizationId: Types.ObjectId;
    kind: 'subscription' | 'pack';
    externalKey: string;
    lines: { kind: 'plan' | 'pack' | 'fee'; description: string; amount: number }[];
    tax: BillingTax;
    paidAt: Date;
    /** Who made it, and the day it falls due, when it is made before it is paid (a renewal). */
    createdBy?: string;
    dueDate?: string;
    term?: { plan: PlanId; billingInterval: BillingInterval; monthlyPrice?: number };
    pack?: { transactions: number };
  }) {
    const existing = await BillingCharge.findOne({ externalKey: input.externalKey });
    if (existing) return existing;
    const totals = chargeTotals(
      input.lines.map((line) => line.amount),
      input.tax,
    );
    try {
      return await BillingCharge.create({
        organizationId: input.organizationId,
        number: `COB-${String(await nextSequence('billingCharge')).padStart(6, '0')}`,
        kind: input.kind,
        externalKey: input.externalKey,
        period: dominicanPeriod(input.paidAt),
        lines: input.lines,
        ...totals,
        tax: input.tax,
        paidAmount: 0,
        balance: totals.total,
        status: 'open',
        dueDate: input.dueDate ?? dominicanDate(input.paidAt),
        createdBy: input.createdBy ?? 'system:handypay',
        ...(input.term && { term: input.term }),
        ...(input.pack && { pack: input.pack }),
      });
    } catch (err) {
      const raced =
        isDuplicateKey(err) && (await BillingCharge.findOne({ externalKey: input.externalKey }));
      if (raced) return raced;
      throw err;
    }
  }

  /**
   * A term of the subscription was paid: the Organization's charge for it is made, paid (which
   * issues its e-CF), and the term it pays for begins or is extended. The charge is named by the
   * period HandyPay says the subscription is in, since the same payment can be reported by the
   * checkout, by `invoice.paid` and by asking HandyPay, each with its own reference. Safe to run
   * again for the same period, whatever stage a previous run reached.
   */
  async function settleTerm(
    mandate: MandateDocument,
    subscription: ProviderSubscription,
    payment: CardPayment,
  ): Promise<Outcome> {
    const periodStart = subscription.currentPeriodStart;
    if (!periodStart) {
      return {
        result: 'unmatched',
        problem: `HandyPay no dijo qué período de la suscripción ${subscription.id} se pagó: revíselo.`,
      };
    }
    if (await isRecorded(mandate, periodStart)) return { result: 'processed' };
    const key = `hp:${periodRef(mandate, periodStart)}`;
    let charge = await BillingCharge.findOne({ externalKey: key });
    if (!charge) {
      const paid = fromCents(payment.amountCents);
      if (toCents(paid) !== toCents(mandate.snapshot.total)) {
        return {
          result: 'unmatched',
          problem: `HandyPay cobró ${pesos(paid)} y la suscripción acordada es de ${pesos(mandate.snapshot.total)}: revíselo.`,
        };
      }
      const organization = await findOrganization(mandate.organizationId);
      const periodMonths = mandate.snapshot.billingInterval === 'annual' ? 12 : 1;
      const next = termAfterPayment(
        organization.term,
        periodMonths,
        payment.paidAt,
        mandate.paidPeriods > 0 || mandate.continuesTerm,
      );
      const startsOn = lastPeriodStart(next);
      const endsOn = addDays(dominicanDate(next.paidThrough), -1);
      charge = await createCardCharge({
        organizationId: mandate.organizationId,
        kind: 'subscription',
        externalKey: key,
        lines: mandate.snapshot.lines.map((line) => ({
          kind: line.kind,
          description:
            line.kind === 'plan'
              ? `${line.description}, del ${dmy(startsOn)} al ${dmy(endsOn)}`.slice(0, 250)
              : line.description,
          amount: line.amount,
        })),
        tax: mandate.snapshot.tax,
        paidAt: payment.paidAt,
        term: {
          plan: mandate.snapshot.plan as PlanId,
          billingInterval: mandate.snapshot.billingInterval,
          ...(typeof mandate.snapshot.monthlyPrice === 'number' && {
            monthlyPrice: mandate.snapshot.monthlyPrice,
          }),
        },
      });
    }
    if (charge.status === 'open') {
      const outcome = await recordPayment(charge, payment);
      if (outcome.result !== 'processed') return outcome;
    }
    await fulfilTerm(charge._id, mandate._id, payment.paidAt);
    if (subscription.currentPeriodEnd) {
      await CollectionMandate.updateOne(
        { _id: mandate._id },
        { $set: { nextChargeAt: subscription.currentPeriodEnd } },
      );
    }
    return { result: 'processed' };
  }

  /** Begins or extends the term a paid charge pays for, once. */
  async function fulfilTerm(
    chargeId: Types.ObjectId,
    /** The card subscription that paid it; none when it was paid with a payment link (a renewal). */
    mandateId: Types.ObjectId | null,
    paidAt: Date,
  ): Promise<void> {
    let activated:
      { organization: OrganizationDocument; amount: number; byCard: boolean } | undefined;
    await mongoose.connection.transaction(async (session) => {
      const charge = await BillingCharge.findOneAndUpdate(
        { _id: chargeId, fulfilledAt: { $exists: false } },
        { $set: { fulfilledAt: now() } },
        { session },
      );
      const mandate = mandateId
        ? await CollectionMandate.findById(mandateId).session(session)
        : null;
      if (!charge?.term || (mandateId && !mandate)) return;
      const organization = await Organization.findById(charge.organizationId).session(session);
      if (!organization) return;

      const periodMonths = charge.term.billingInterval === 'annual' ? 12 : 1;
      organization.set(
        'term',
        termAfterPayment(
          organization.term,
          periodMonths,
          paidAt,
          // A renewal paid by link continues the term it follows, or starts a new one if it lapsed.
          mandate ? mandate.paidPeriods > 0 || mandate.continuesTerm : true,
        ),
      );
      organization.set({ plan: charge.term.plan, billingInterval: charge.term.billingInterval });
      // Paying ends the trial: what is paid for now is the subscription.
      organization.set('trialEndsAt', undefined);
      // Paying by card leaves the transfers: what it was to pay that way and has not, is cancelled.
      organization.set('billing.manual', undefined);
      await organization.save({ session });
      await BillingCharge.updateMany(
        {
          organizationId: organization._id,
          kind: { $in: [...REPLACEABLE_CHARGE_KINDS] },
          isCurrent: true,
          status: 'open',
        },
        {
          $set: {
            status: 'void',
            isCurrent: false,
            voidedAt: now(),
            voidReason: 'Pasó a pagar con tarjeta.',
          },
        },
        { session },
      );
      if (typeof charge.term.monthlyPrice === 'number') {
        await Organization.updateOne(
          { _id: organization._id },
          { $set: { 'contract.monthlyPrice': charge.term.monthlyPrice } },
          { session },
        );
      }
      if (mandate) {
        await CollectionMandate.updateOne(
          { _id: mandate._id },
          {
            $inc: { paidPeriods: 1 },
            $set: { status: 'active', dunningStage: 0, continuesTerm: false },
            $unset: { pastDueSince: 1 },
          },
          { session },
        );
      }
      activated = { organization, amount: charge.total, byCard: !!mandate };
    });
    if (activated) {
      const { organization, amount, byCard } = activated;
      // Its transfer charges are gone: what locked it for one of them no longer does.
      await releaseOverdueLock(organization._id, now());
      const term = organization.term;
      if (term) {
        await emailOrganization(organization, 'Su suscripción a BillingSoft está al día', {
          heading: 'Su suscripción está al día',
          paragraphs: [
            `Recibimos su pago de ${pesos(amount)}. Su plan está pagado hasta el ${dmy(addDays(dominicanDate(term.paidThrough), -1))}.`,
            byCard
              ? `Se renovará automáticamente el ${dmy(dominicanDate(term.paidThrough))}, con la misma tarjeta, por el mismo monto. Le enviaremos el comprobante fiscal por este medio.`
              : `Su plan vence el ${dmy(dominicanDate(term.paidThrough))}: unos días antes le enviaremos un enlace para pagar la renovación. Le enviaremos el comprobante fiscal por este medio.`,
          ],
          action: { label: 'Ver mi suscripción', url: subscriptionPage() },
        });
      }
    }
  }

  /** Transactions were paid for: their charge is made and paid, and they are granted, once. */
  async function settlePack(
    orderId: string,
    payment: { paymentRef: string; amountCents: number },
    paidAt: Date,
  ): Promise<Outcome> {
    if (!Types.ObjectId.isValid(orderId)) {
      return { result: 'unmatched', problem: 'El pago nombra una compra inválida.' };
    }
    const order = await PackOrder.findById(orderId);
    if (!order) return { result: 'unmatched', problem: 'La compra del pago no existe.' };
    if (toCents(fromCents(payment.amountCents)) !== toCents(order.total)) {
      return {
        result: 'unmatched',
        problem: `Se pagaron ${pesos(fromCents(payment.amountCents))} y la compra era de ${pesos(order.total)}: revíselo.`,
      };
    }
    const charge = await createCardCharge({
      organizationId: order.organizationId,
      kind: 'pack',
      externalKey: `hp:${payment.paymentRef}`,
      lines: order.lines,
      tax: order.tax,
      paidAt,
      pack: { transactions: order.quantity },
    });
    const outcome = await recordPayment(charge, { ...payment, paidAt });
    if (outcome.result !== 'processed') return outcome;

    let granted = false;
    await mongoose.connection.transaction(async (session) => {
      const claimed = await BillingCharge.findOneAndUpdate(
        { _id: charge._id, fulfilledAt: { $exists: false } },
        { $set: { fulfilledAt: now() } },
        { session },
      );
      if (!claimed) return;
      await Organization.updateOne(
        { _id: order.organizationId },
        { $inc: { packBalance: order.quantity } },
        { session },
      );
      await PackOrder.updateOne(
        { _id: order._id },
        { $set: { status: 'paid', paidAt } },
        { session },
      );
      granted = true;
    });
    if (granted) {
      const organization = await Organization.findById(order.organizationId);
      if (organization) {
        await emailOrganization(organization, 'Sus transacciones adicionales están listas', {
          heading: 'Transacciones acreditadas',
          paragraphs: [
            `Acreditamos ${order.quantity} transacciones a ${organization.razonSocial}. Ya puede seguir emitiendo.`,
            `Ahora tiene ${organization.packBalance} transacciones adicionales disponibles. No vencen: se usan solo cuando las de su plan se agotan.`,
          ],
          action: { label: 'Ver mi suscripción', url: subscriptionPage() },
        });
      }
    }
    return outcome;
  }

  /** Makes a mandate active (HandyPay confirmed its subscription) and retires the one it replaces. */
  async function activate(
    mandate: MandateDocument,
    subscriptionId: string,
    customerId?: string,
  ): Promise<void> {
    // Renewing again: the cancellation no longer stands, and the card pays what a link asked for.
    await Organization.updateOne(
      { _id: mandate.organizationId, 'term.canceledAt': { $exists: true } },
      { $unset: { 'term.canceledAt': 1 } },
    );
    await voidRenewalCharges(mandate.organizationId, 'Pagará la tarjeta de su suscripción');
    const previous = await CollectionMandate.find({
      organizationId: mandate.organizationId,
      status: { $in: ['active', 'past_due'] },
      _id: { $ne: mandate._id },
    });
    for (const old of previous) {
      const charging =
        !!old.hpSubscriptionId &&
        (await requireProvider()
          .getSubscription(old.hpSubscriptionId)
          .then((subscription) => isOwed(old, subscription))
          .catch((err: unknown) => {
            logger.warn(
              { err, mandate: String(old._id) },
              'Could not ask about a replaced renewal',
            );
            return false;
          }));
      if (charging) {
        await alertOperators('Se cobró una renovación y un plan nuevo a la vez', [
          `Una organización confirmó una suscripción nueva mientras HandyPay cobraba ${pesos(old.amount)} de la anterior (${old.hpSubscriptionId}).`,
          'Ese cobro no se registra solo: búsquelo en el portal de HandyPay y devuélvalo o regístrelo.',
        ]);
      }
      await CollectionMandate.updateOne(
        { _id: old._id },
        { $set: { status: 'canceled', canceledAt: now() } },
      );
      if (old.hpSubscriptionId && provider) {
        await provider.cancelSubscription(old.hpSubscriptionId).catch((err: unknown) => {
          logger.warn(
            { err, mandate: String(old._id) },
            'Could not cancel the replaced HandyPay subscription',
          );
        });
      }
    }
    await CollectionMandate.updateOne(
      { _id: mandate._id },
      {
        $set: {
          status: 'active',
          hpSubscriptionId: subscriptionId,
          ...(customerId && { hpCustomerId: customerId }),
        },
        $unset: { pastDueSince: 1 },
      },
    );
  }

  const SUBSCRIPTION_STATUS: Record<string, MandateStatus | undefined> = {
    active: 'active',
    trialing: 'active',
    past_due: 'past_due',
    unpaid: 'past_due',
    canceled: 'canceled',
    incomplete_expired: 'canceled',
  };

  async function markCanceled(mandate: MandateDocument): Promise<Outcome> {
    await CollectionMandate.updateOne(
      { _id: mandate._id, status: { $ne: 'canceled' } },
      { $set: { status: 'canceled', canceledAt: now() } },
    );
    return { result: 'processed' };
  }

  /** The card could not be charged: the Organization is told at once, and issues through its grace. */
  async function markPastDue(mandate: MandateDocument, periodStart?: Date): Promise<void> {
    await CollectionMandate.updateOne(
      { _id: mandate._id, status: { $ne: 'canceled' } },
      { $set: { status: 'past_due', ...(!mandate.pastDueSince && { pastDueSince: now() }) } },
    );
    if (mandate.dunningStage < 1) await sendDunning(mandate._id, 1);
    if (mandate.status === 'active' && periodStart && (await isRecorded(mandate, periodStart))) {
      await alertOperators('HandyPay no cobró una renovación ya registrada', [
        `La renovación de ${pesos(mandate.amount)} de la suscripción ${mandate.hpSubscriptionId} se registró como pagada y HandyPay ahora dice que la tarjeta falló.`,
        'Confírmelo en el portal de HandyPay y, si no se cobró, revierta el pago en Facturación → Pagos.',
      ]);
    }
  }

  /** Brings a mandate in line with what HandyPay says of its subscription, recording a term it charged. */
  async function syncSubscription(
    mandate: MandateDocument,
    subscription: ProviderSubscription,
  ): Promise<Outcome> {
    const mapped = SUBSCRIPTION_STATUS[subscription.status];
    if (!mapped || mandate.status === 'canceled') return { result: 'processed' };
    if (mapped === 'canceled') return markCanceled(mandate);
    if (mandate.status === 'pending') {
      await activate(mandate, subscription.id, subscription.customerId);
    }
    const { currentPeriodStart: start, currentPeriodEnd } = subscription;
    if (mapped === 'past_due') {
      await markPastDue(mandate, start);
      return { result: 'processed' };
    }
    const owed = await isOwed(mandate, subscription);
    if (owed && start && now().getTime() - start.getTime() >= RENEWAL_CHARGED_AFTER_MS) {
      if (subscription.amountCents === undefined) {
        return {
          result: 'unmatched',
          problem: `HandyPay renovó la suscripción ${subscription.id} sin decir el monto: revíselo.`,
        };
      }
      const { invoice } = mandate;
      const settled = await settleTerm(mandate, subscription, {
        paymentRef: periodRef(mandate, start),
        ...(invoice?.periodStart.getTime() === start.getTime() && { invoiceRef: invoice.ref }),
        amountCents: subscription.amountCents,
        // A card that had failed was charged when it recovered, not when the period began.
        paidAt: mandate.status === 'past_due' ? now() : start,
      });
      if (settled.result !== 'processed') return settled;
    }
    await CollectionMandate.updateOne(
      { _id: mandate._id, status: { $ne: 'canceled' } },
      {
        $set: {
          status: 'active',
          dunningStage: 0,
          // Until its period is recorded it stays due, and HandyPay is asked again.
          ...(!owed && currentPeriodEnd && { nextChargeAt: currentPeriodEnd }),
        },
        $unset: { pastDueSince: 1 },
      },
    );
    return { result: 'processed' };
  }

  /**
   * Asks HandyPay about a mandate and applies what it says; a charge that cannot be recorded is told
   * to the operators, once per period. Returns HandyPay's answer.
   */
  async function confirmRenewal(mandate: MandateDocument): Promise<ProviderSubscription> {
    const subscription = await requireProvider().getSubscription(mandate.hpSubscriptionId!);
    const outcome = await syncSubscription(mandate, subscription);
    if (outcome.result === 'unmatched') {
      const { currentPeriodStart } = subscription;
      const told = await CollectionMandate.findOneAndUpdate(
        { _id: mandate._id, alertedPeriodStart: { $ne: currentPeriodStart } },
        { $set: { alertedPeriodStart: currentPeriodStart } },
      );
      if (told) {
        await alertOperators('Una renovación de HandyPay necesita su atención', [
          outcome.problem,
          `Suscripción ${mandate.hpSubscriptionId}. Compárela en Facturación → Diagnóstico.`,
        ]);
      }
    }
    return subscription;
  }

  /**
   * Refuses to end or replace a card subscription while HandyPay charges its renewal: that charge
   * would belong to no term, or be paid twice. One already charged is recorded first.
   */
  async function requireNotCharging(organizationId: Types.ObjectId): Promise<void> {
    const mandate = await liveMandate(organizationId);
    if (mandate?.status !== 'active' || !mandate.hpSubscriptionId) return;
    if (mandate.nextChargeAt && mandate.nextChargeAt > now()) return;
    let subscription;
    try {
      subscription = await confirmRenewal(mandate);
    } catch (err) {
      // One HandyPay no longer knows charges nothing.
      if (err instanceof ProviderError && err.status === 404) return;
      return providerFailure(err, 'ask about the renewal');
    }
    const start = subscription.currentPeriodStart;
    if (
      start &&
      now().getTime() - start.getTime() < RENEWAL_CHARGED_AFTER_MS &&
      (await isOwed(mandate, subscription))
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'La renovación se está cobrando a la tarjeta registrada. Inténtelo de nuevo en unas horas.',
      );
    }
  }

  /**
   * Whether an event is about something BillingSoft made. The HandyPay account is shared with other
   * products and its endpoints deliver all of its activity, so BillingSoft acts only on what it can
   * show is its own: the `source` tag its checkouts carry, or something its own database already
   * holds (a session, a subscription, a charge or a pack order it created). Anything else is another
   * product's and is ignored, never acted on and never shown as a problem.
   *
   * An invoice or a payment often carries no metadata, so the subscription behind it is asked of
   * HandyPay. A failed lookup throws, and the event is tried again: it is never ignored for a
   * HandyPay outage. HandyPay not knowing the subscription at all is left to wait, as before.
   */
  async function isOurs(fact: Fact, source: string | undefined): Promise<boolean> {
    if (source === EVENT_SOURCE) return true;
    const known = (id: string | undefined) => !!id && Types.ObjectId.isValid(id);

    switch (fact.kind) {
      // Judged where they are applied: a refund only touches a payment recorded here, and a dispute
      // only raises an alert for one. An unreadable event is shown, not hidden.
      case 'ignored':
      case 'unreadable':
      case 'refunded':
      case 'dispute':
        return true;

      case 'checkout_completed': {
        if (await CollectionMandate.exists({ checkoutSessionId: fact.sessionId })) return true;
        if (await PackOrder.exists({ checkoutSessionId: fact.sessionId })) return true;
        const { chargeId, orderId } = fact.payment ?? {};
        if (known(orderId) && (await PackOrder.exists({ _id: orderId }))) return true;
        if (known(chargeId) && (await BillingCharge.exists({ _id: chargeId }))) return true;
        return false;
      }

      case 'payment_received':
      case 'payment_failed':
      case 'subscription_changed': {
        const chargeId = fact.kind === 'payment_received' ? fact.chargeId : undefined;
        if (known(chargeId) && (await BillingCharge.exists({ _id: chargeId }))) return true;
        if (!fact.subscriptionId) return false;
        if (await CollectionMandate.exists({ hpSubscriptionId: fact.subscriptionId })) return true;
        if (!provider) return false;
        let subscription;
        try {
          subscription = await provider.getSubscription(fact.subscriptionId);
        } catch (err) {
          if (err instanceof ProviderError && err.status === 404) return true;
          throw err;
        }
        if (subscription.metadata.source === EVENT_SOURCE) return true;
        // Created before the tag existed: its mandate (named in its metadata) is ours.
        const mandateId = subscription.metadata.mandateId;
        return known(mandateId) && !!(await CollectionMandate.exists({ _id: mandateId }));
      }
    }
  }

  async function applyFact(fact: Fact, event: ProviderEventDocument): Promise<Outcome> {
    switch (fact.kind) {
      case 'ignored':
        return { result: 'ignored' };
      case 'unreadable':
        return { result: 'unmatched', problem: fact.reason };

      case 'payment_received': {
        // A pay link: the charge travels with the payment.
        if (fact.chargeId) {
          if (!Types.ObjectId.isValid(fact.chargeId)) {
            return { result: 'unmatched', problem: 'El pago nombra un cobro inválido.' };
          }
          const charge = await BillingCharge.findById(fact.chargeId);
          if (!charge) return { result: 'unmatched', problem: 'El cobro del pago no existe.' };
          return payByLink(charge, fact);
        }
        // A subscription's invoice: a term was paid.
        const mandate = await mandateFor(fact);
        if (!mandate) {
          return {
            result: 'wait',
            problem: 'Aún no se sabe a qué organización pertenece esta suscripción.',
          };
        }
        const subscription = await requireProvider().getSubscription(fact.subscriptionId!);
        if (mandate.status === 'pending') {
          await activate(mandate, subscription.id, fact.customerId);
        }
        return settleTerm(mandate, subscription, fact);
      }

      case 'payment_failed': {
        const mandate = await mandateFor(fact);
        if (!mandate) return { result: 'wait', problem: 'Suscripción aún desconocida.' };
        if (mandate.status !== 'canceled') await markPastDue(mandate);
        return { result: 'processed' };
      }

      case 'checkout_completed': {
        if (fact.mode === 'payment') {
          if (!fact.paid || !fact.payment)
            return { result: 'ignored', problem: 'Pago aún no confirmado.' };
          const { chargeId, orderId, ...payment } = fact.payment;
          if (orderId) return settlePack(orderId, payment, event.receivedAt);
          if (!chargeId || !Types.ObjectId.isValid(chargeId)) {
            return { result: 'unmatched', problem: 'El pago no nombra un cobro.' };
          }
          const charge = await BillingCharge.findById(chargeId);
          if (!charge) return { result: 'unmatched', problem: 'El cobro del pago no existe.' };
          return payByLink(charge, { ...payment, paidAt: event.receivedAt });
        }
        const mandate = await CollectionMandate.findOne({ checkoutSessionId: fact.sessionId });
        if (!mandate) return { result: 'wait', problem: 'Aún no se conoce esta sesión de pago.' };
        if (!fact.subscriptionId)
          return { result: 'unmatched', problem: 'La sesión no trae la suscripción.' };
        // Ask HandyPay rather than trust the payload alone: the subscription is the Organization's.
        const subscription = await requireProvider().getSubscription(fact.subscriptionId);
        const owner = subscription.metadata.organizationId;
        if (owner && owner !== String(mandate.organizationId)) {
          return { result: 'unmatched', problem: 'La suscripción pertenece a otra organización.' };
        }
        const mapped = SUBSCRIPTION_STATUS[subscription.status];
        if (mapped === 'canceled')
          return { result: 'ignored', problem: 'La suscripción ya está cancelada.' };
        await activate(mandate, fact.subscriptionId, fact.customerId ?? subscription.customerId);
        if (mapped === 'past_due') {
          await CollectionMandate.updateOne(
            { _id: mandate._id },
            { $set: { status: 'past_due', pastDueSince: now() } },
          );
        }
        // Charged when the card was entered: this event is the only notice of that payment.
        if (fact.invoice) {
          return settleTerm(mandate, subscription, {
            paymentRef: fact.invoice.ref,
            invoiceRef: fact.invoice.ref,
            amountCents: fact.invoice.amountCents,
            paidAt: fact.invoice.paidAt,
          });
        }
        return { result: 'processed' };
      }

      case 'subscription_changed': {
        const mandate = await mandateFor(fact);
        if (!mandate) return { result: 'ignored', problem: 'Suscripción aún no registrada.' };
        if (fact.status === 'canceled') return markCanceled(mandate);
        if (fact.period) {
          mandate.set('invoice', {
            ref: fact.period.invoiceRef,
            periodStart: fact.period.startsAt,
          });
          await CollectionMandate.updateOne(
            { _id: mandate._id },
            { $set: { invoice: mandate.invoice } },
          );
        }
        return syncSubscription(
          mandate,
          await requireProvider().getSubscription(fact.subscriptionId),
        );
      }

      case 'refunded': {
        const payment = await BillingPayment.findOne({
          $or: [
            { 'provider.paymentRef': { $in: fact.refs } },
            { 'provider.invoiceRef': { $in: fact.refs } },
          ],
        });
        if (!payment)
          return {
            result: 'ignored',
            problem: 'El reembolso no corresponde a un pago registrado.',
          };
        const whole =
          fact.amountRefundedCents !== undefined &&
          fact.amountRefundedCents >= toCents(payment.amount);
        if (!whole) {
          return {
            result: 'unmatched',
            problem: `Reembolso parcial o sin monto de un pago de ${pesos(payment.amount)}: revíselo y, si corresponde, revierta el pago.`,
          };
        }
        if (payment.status === 'recorded') {
          await payments.reverse(payment._id, 'Reembolso hecho en HandyPay', 'handypay');
        }
        // Also when the payment was already reversed by hand: what it granted goes back once.
        await takeBackCardCharge(payment.chargeId, now);
        return { result: 'processed' };
      }

      case 'dispute': {
        const payment = await BillingPayment.findOne({
          $or: [
            { 'provider.paymentRef': { $in: fact.refs } },
            { 'provider.invoiceRef': { $in: fact.refs } },
          ],
        });
        // The account is shared: a dispute over a payment BillingSoft never recorded is another
        // product's (the payment of ours that could not be placed already told the operators).
        if (!payment) {
          return {
            result: 'ignored',
            problem: 'La disputa no corresponde a un pago registrado en BillingSoft.',
          };
        }
        await alertOperators(
          fact.stage === 'opened' ? 'Disputa abierta en HandyPay' : 'Disputa cerrada en HandyPay',
          [
            `La disputa corresponde a un pago de ${pesos(payment.amount)} (cobro ${String(payment.chargeId)}).`,
            fact.stage === 'opened'
              ? 'Responda con evidencia en el portal de HandyPay antes del plazo.'
              : `Resultado: ${fact.outcome ?? 'desconocido'}. Si se perdió, revierta el pago en Facturación → Pagos.`,
          ],
        );
        return { result: 'processed' };
      }
    }
  }

  /** Applies one stored event, and records how it went. Never throws. */
  async function process(event: ProviderEventDocument): Promise<ProviderEventDocument> {
    let outcome: Outcome;
    try {
      const envelope = eventEnvelopeSchema.safeParse(event.payload);
      if (!envelope.success) {
        outcome = { result: 'unmatched', problem: 'El evento no tiene el formato esperado.' };
      } else {
        const fact = readEvent(envelope.data, event.receivedAt);
        outcome = (await isOurs(fact, sourceOf(envelope.data)))
          ? await applyFact(fact, event)
          : { result: 'ignored', problem: FOREIGN_PROBLEM, foreign: true };
      }
    } catch (err) {
      const attempts = event.attempts + 1;
      logger.warn({ err, event: event.eventId, attempts }, 'Could not apply a HandyPay event');
      const giveUp = attempts >= MAX_ATTEMPTS;
      const problem =
        err instanceof ProviderError
          ? `HandyPay: ${err.message}`
          : `Error inesperado al aplicar el evento: ${err instanceof Error ? err.message.slice(0, 300) : 'desconocido'}`;
      const failed = (await ProviderEventModel.findByIdAndUpdate(
        event._id,
        {
          $set: {
            status: 'failed',
            problem,
            attempts,
            nextAttemptAt: giveUp ? undefined : new Date(now().getTime() + 2 ** attempts * 60_000),
          },
        },
        { returnDocument: 'after' },
      ))!;
      if (giveUp) await alertOnce(failed, 'No se pudo aplicar un evento de HandyPay');
      return failed;
    }

    const waited = now().getTime() - event.receivedAt.getTime();
    if (outcome.result === 'wait' && waited >= WAIT_FOR_CHARGE_MS) {
      outcome = { result: 'unmatched', problem: outcome.problem };
    }
    const updated = (await ProviderEventModel.findByIdAndUpdate(
      event._id,
      outcome.result === 'wait'
        ? {
            $set: {
              status: 'received',
              problem: outcome.problem,
              nextAttemptAt: new Date(now().getTime() + WAIT_PAUSE_MS),
            },
            $inc: { attempts: 1 },
          }
        : {
            $set: {
              status: outcome.result,
              processedAt: now(),
              ...('problem' in outcome && outcome.problem && { problem: outcome.problem }),
              ...('foreign' in outcome && outcome.foreign && { foreign: true }),
            },
            $unset: { nextAttemptAt: 1 },
            $inc: { attempts: 1 },
          },
      { returnDocument: 'after' },
    ))!;
    if (outcome.result === 'unmatched') {
      await alertOnce(updated, 'Un pago de HandyPay necesita su atención');
    }
    return updated;
  }

  async function alertOnce(event: ProviderEventDocument, subject: string): Promise<void> {
    const claimed = await ProviderEventModel.findOneAndUpdate(
      { _id: event._id, alertedAt: { $exists: false } },
      { $set: { alertedAt: now() } },
    );
    if (!claimed) return;
    await alertOperators(subject, [
      `Evento ${event.type} (${event.eventId}).`,
      event.problem ?? 'Sin detalle.',
      'Revíselo en Facturación → Configuración → Eventos de HandyPay. El dinero no se pierde: el evento queda guardado.',
    ]);
  }

  // ─── Renewals nothing charges by itself ───────────────────────────────────────

  /** How long before a term ends the renewal is asked for. */
  const RENEWAL_NOTICE_DAYS = 7;

  /** 1: a week or so ahead; 2: the last two days; 3: the term ended and the grace runs. */
  const renewalStageOf = (paidThrough: Date, instant: Date): 1 | 2 | 3 => {
    const days = (paidThrough.getTime() - instant.getTime()) / DAY_MS;
    return days <= 0 ? 3 : days <= 2 ? 2 : 1;
  };

  /**
   * Asks `organization` to pay the renewal of its term with a link: the charge is made (once per
   * term, as a card renewal's would be, and paid the same way, with its e-CF issued then) and
   * emailed. Returns whether it was sent.
   */
  async function askRenewal(
    organization: OrganizationDocument,
    stage: 1 | 2 | 3,
  ): Promise<boolean> {
    const term = organization.term!;
    const plan = planCheckout(organization, {}, await settings(), await currentPrices(), now());
    if (!plan) return false;
    const key = `renewal:${String(organization._id)}:${dominicanDate(term.paidThrough)}`;
    const dueOn = dominicanDate(term.paidThrough);
    const endsOn = dmy(addDays(addMonths(dueOn, plan.periodMonths), -1));
    const charge = await createCardCharge({
      organizationId: organization._id,
      kind: 'subscription',
      externalKey: key,
      lines: plan.snapshot.lines.map((line) => ({
        kind: line.kind,
        description:
          line.kind === 'plan'
            ? `${line.description}, del ${dmy(dueOn)} al ${endsOn}`.slice(0, 250)
            : line.description,
        amount: line.amount,
      })),
      tax: plan.snapshot.tax,
      paidAt: term.paidThrough,
      dueDate: dueOn,
      createdBy: 'system:renewal',
      term: {
        plan: plan.plan,
        billingInterval: plan.billingInterval,
        monthlyPrice: plan.snapshot.monthlyPrice,
      },
    });
    if (charge.status === 'paid' || charge.balance <= 0) return false;

    // Claimed before it is sent, so two runs never send the same notice.
    const claimed = await Organization.updateOne(
      {
        _id: organization._id,
        $or: [
          { renewalNotice: { $exists: false } },
          { 'renewalNotice.paidThrough': { $ne: term.paidThrough } },
          { 'renewalNotice.stage': { $lt: stage } },
        ],
      },
      { $set: { renewalNotice: { paidThrough: term.paidThrough, stage } } },
    );
    if (claimed.modifiedCount === 0) return false;

    const link = await payLink(charge._id, organization._id);
    const ends = dmy(dueOn);
    const until = dmy(dominicanDate(graceEnd(term.paidThrough)));
    const sent = await emailOrganization(
      organization,
      stage === 3
        ? 'Pague su renovación de BillingSoft'
        : 'Su suscripción a BillingSoft se renueva',
      {
        heading:
          stage === 3 ? 'Pague su renovación para seguir emitiendo' : 'Es hora de renovar su plan',
        paragraphs: [
          stage === 3
            ? `El período pagado de ${organization.razonSocial} terminó el ${ends}. Tiene hasta el ${until} para pagar la renovación (${pesos(charge.balance)}); después BillingSoft dejará de emitir comprobantes hasta que se pague. Sus documentos y sus datos seguirán disponibles.`
            : `El plan de ${organization.razonSocial} está pagado hasta el ${lastDayOf(term)}. Para renovarlo, pague ${pesos(charge.balance)} con tarjeta antes del ${ends}.`,
          'No tiene un cobro automático: nada se cobra hasta que usted pague desde el enlace de abajo. Al recibir el pago le enviamos su comprobante fiscal.',
          `Si no desea renovar, cancele su suscripción desde ${subscriptionPage()} y no se le cobrará más.`,
        ],
        action: { label: 'Pagar la renovación', url: link.url },
      },
    );
    if (!sent) {
      // Not sent: it is asked again on the next run.
      await Organization.updateOne({ _id: organization._id }, { $unset: { renewalNotice: 1 } });
    }
    return sent;
  }

  // ─── Dunning ──────────────────────────────────────────────────────────────────

  /** Tells the Organization its card could not be charged, with the way to fix it. */
  async function sendDunning(mandateId: Types.ObjectId, stage: 1 | 2 | 3): Promise<void> {
    const mandate = await CollectionMandate.findById(mandateId);
    if (!mandate || mandate.status !== 'past_due') return;
    const claimed = await CollectionMandate.findOneAndUpdate(
      { _id: mandate._id, dunningStage: { $lt: stage } },
      { $set: { dunningStage: stage } },
    );
    if (!claimed) return;
    const organization = await Organization.findById(mandate.organizationId);
    if (!organization) return;

    let url = subscriptionPage();
    if (provider && mandate.hpSubscriptionId) {
      try {
        url = (await provider.createPortalSession(mandate.hpSubscriptionId, subscriptionPage()))
          .url;
      } catch (err) {
        logger.warn({ err }, 'No portal link for a dunning email; pointing to the dashboard');
      }
    }
    const term = organization.term;
    const until = term ? dmy(dominicanDate(graceEnd(term.paidThrough))) : undefined;
    await emailOrganization(organization, 'No pudimos cobrar su tarjeta', {
      heading: 'No pudimos cobrar su tarjeta',
      paragraphs: [
        `El cobro automático de su suscripción a BillingSoft (${pesos(mandate.amount)}) no pudo completarse.`,
        stage === 1
          ? 'Esto suele deberse a fondos insuficientes, una tarjeta vencida o un bloqueo del banco. Actualice su tarjeta para que el cobro se reintente.'
          : 'Su suscripción sigue sin pagarse. Actualice su tarjeta o pague desde su panel.',
        until
          ? `Si no se paga antes del ${until}, BillingSoft dejará de emitir comprobantes para su organización hasta que se pague. Sus documentos y sus datos seguirán disponibles.`
          : 'Mientras no se pague, BillingSoft no podrá emitir comprobantes para su organización.',
      ],
      action: { label: 'Actualizar tarjeta', url },
    });
    if (stage === 3) {
      await alertOperators('Una tarjeta lleva 7 días sin poder cobrarse', [
        `La organización ${organization.razonSocial} (${organization.rnc}) tiene su tarjeta con problemas desde el ${mandate.pastDueSince?.toISOString().slice(0, 10) ?? 'desconocido'}.`,
        'Considere contactarla o enviarle un enlace de pago.',
      ]);
    }
  }

  // ─── Public surface ───────────────────────────────────────────────────────────

  return {
    enabled,
    status,
    quote,
    startCheckout,
    portal,
    stopAutoCharge,
    cancel,
    handToPartner,
    resume,
    requireNotCharging,
    packQuote,
    buyPack,

    /** Whether one of the Organization's purchases has been paid (and so credited). */
    async packOrder(organizationId: Types.ObjectId, orderId: string) {
      const order = Types.ObjectId.isValid(orderId)
        ? await PackOrder.findOne({ _id: orderId, organizationId })
        : null;
      if (!order) throw new AppError(404, 'NOT_FOUND', 'La compra no existe.');
      return { status: order.status, quantity: order.quantity };
    },

    payLink,
    emailPayLink,

    /** The Organization's newest charges (not voided), for it to see and pay. */
    async ownCharges(organizationId: Types.ObjectId, today: string) {
      const charges = await BillingCharge.find({ organizationId, status: { $ne: 'void' } })
        .sort({ createdAt: -1 })
        .limit(12);
      const { cardFee } = await settings();
      return charges.map((charge) => {
        const owes = charge.balance > 0 && charge.status !== 'refunded';
        const fee = owes ? cardFeeOn(charge, cardFee).gross : 0;
        return {
          id: String(charge._id),
          number: charge.number,
          kind: charge.kind ?? 'monthly',
          period: charge.period,
          total: charge.total,
          balance: charge.balance,
          status: charge.status as 'open' | 'partial' | 'paid' | 'refunded',
          dueDate: charge.dueDate,
          overdue: charge.balance > 0 && charge.dueDate < today,
          // What paying it by card costs, with the processor's fee which is the payer's.
          ...(owes && { card: { total: fromCents(toCents(charge.balance) + toCents(fee)), fee } }),
        };
      });
    },

    /**
     * A verified webhook delivery: stored under its event id (a second delivery stops here), then
     * applied. Returns once it is safely stored, whatever applying it came to.
     */
    async receive(envelope: EventEnvelope, payload: unknown): Promise<{ duplicate: boolean }> {
      let event: ProviderEventDocument;
      try {
        event = await ProviderEventModel.create({
          eventId: envelope.id,
          type: envelope.type,
          payload,
          receivedAt: now(),
          // The inline application below normally settles it; if the server dies in between, the
          // job finds it here.
          nextAttemptAt: new Date(now().getTime() + 2 * 60_000),
        });
      } catch (err) {
        if (isDuplicateKey(err)) return { duplicate: true };
        throw err;
      }
      // HandyPay waits ten seconds for the answer, and a payment's e-CF is issued while it is recorded:
      // past a budget the answer goes out and the application finishes on its own (the inbox
      // already holds the event, and the job picks it up if the server dies meanwhile).
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        process(event),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, INLINE_BUDGET_MS);
        }),
      ]);
      clearTimeout(timer);
      return { duplicate: false };
    },

    /** The job's pass: events waiting for their time, and ones that failed, applied again. */
    async sweep(): Promise<{ applied: number }> {
      const due = await ProviderEventModel.find({
        status: { $in: ['received', 'failed'] },
        nextAttemptAt: { $lte: now() },
      })
        .sort({ receivedAt: 1 })
        .limit(50);
      for (const event of due) await process(event);
      return { applied: due.length };
    },

    /**
     * The renewals of Organizations nothing charges by itself (the card was taken off, or HandyPay
     * gave up on it): each is asked for with a payment link ahead of its term's end, again at the
     * end, and during the grace. Cancelled ones are not asked. Returns how many were sent.
     */
    async renewals(): Promise<{ sent: number }> {
      if (!provider) return { sent: 0 };
      const instant = now();
      const candidates = await Organization.find({
        isActive: true,
        partnerId: null,
        'term.paidThrough': { $lte: new Date(instant.getTime() + RENEWAL_NOTICE_DAYS * DAY_MS) },
        'term.canceledAt': { $exists: false },
      });
      let sent = 0;
      for (const organization of candidates) {
        const term = organization.term!;
        // Past its grace it is locked: it pays from its dashboard, and is not written to again.
        if (graceEnd(term.paidThrough) <= instant) continue;
        try {
          if (await ineligibleReason(organization)) continue;
          if (await liveOrPendingMandate(organization._id)) continue;
          if (await askRenewal(organization, renewalStageOf(term.paidThrough, instant))) sent++;
        } catch (err) {
          logger.warn(
            { err, organization: String(organization._id) },
            'Could not ask for a renewal',
          );
        }
      }
      return { sent };
    },

    /**
     * Asks HandyPay about every subscription whose next charge is due, once its card has had time to
     * be charged: a renewal is recorded, or its failure noticed, even when no event arrives. Returns
     * how many terms were recorded.
     */
    async confirmRenewals(): Promise<{ recorded: number }> {
      if (!provider) return { recorded: 0 };
      const mandates = await CollectionMandate.find({
        status: { $in: ['active', 'past_due'] },
        hpSubscriptionId: { $type: 'string' },
        // One never asked about has no date, and is due.
        nextChargeAt: { $not: { $gt: new Date(now().getTime() - RENEWAL_CHARGED_AFTER_MS) } },
      });
      let recorded = 0;
      for (const mandate of mandates) {
        try {
          await confirmRenewal(mandate);
          const after = await CollectionMandate.findById(mandate._id).select('paidPeriods');
          if (after && after.paidPeriods > mandate.paidPeriods) recorded++;
        } catch (err) {
          logger.warn({ err, mandate: String(mandate._id) }, 'Could not check a renewal');
        }
      }
      return { recorded };
    },

    /** Reminders to cards that stay past due: after 3 days and after 7. Returns how many were sent. */
    async dunning(): Promise<{ sent: number }> {
      let sent = 0;
      const pastDue = await CollectionMandate.find({
        status: 'past_due',
        pastDueSince: { $lte: new Date(now().getTime() - 3 * DAY_MS) },
      });
      for (const mandate of pastDue) {
        const days = (now().getTime() - mandate.pastDueSince!.getTime()) / DAY_MS;
        const stage = days >= 7 ? 3 : 2;
        if (mandate.dunningStage < stage) {
          await sendDunning(mandate._id, stage);
          sent++;
        }
      }
      return { sent };
    },

    /**
     * An operator looked at an event that could not be applied and decided it needs nothing more
     * (a test payment, one handled by hand): it stops counting as a problem. Kept, with who did it.
     */
    async reviewEvent(id: string, by: string): Promise<boolean> {
      if (!Types.ObjectId.isValid(id)) return false;
      const event = await ProviderEventModel.findOneAndUpdate(
        { _id: id, status: { $in: ['unmatched', 'failed'] } },
        {
          $set: {
            status: 'ignored',
            processedAt: now(),
            problem: `Revisado por ${by}.`,
          },
          $unset: { nextAttemptAt: 1 },
        },
      );
      return !!event;
    },

    /** Events an operator has to look at. */
    problemEvents(): Promise<ProviderEventDocument[]> {
      return ProviderEventModel.find({ status: { $in: ['unmatched', 'failed'] } })
        .sort({ receivedAt: -1 })
        .limit(100);
    },

    /** Whether HandyPay can still charge and be paid out, and the webhook still reaches us. */
    async health(): Promise<CollectionHealth> {
      if (!provider) {
        return { enabled: false, mode: null, account: null, webhook: null, problems: [] };
      }
      const problems: string[] = [];
      let account: CollectionHealth['account'] = null;
      let webhook: CollectionHealth['webhook'] = null;
      try {
        account = await provider.getAccount();
        if (!account.chargesEnabled)
          problems.push('HandyPay no tiene habilitados los cobros (chargesEnabled).');
        if (!account.payoutsEnabled)
          problems.push('HandyPay no tiene habilitados los pagos a su banco (payoutsEnabled).');
      } catch (err) {
        problems.push('No se pudo consultar la cuenta de HandyPay.');
        logger.warn({ err }, 'HandyPay account check failed');
      }
      try {
        const endpoints = await provider.listWebhookEndpoints();
        // An old endpoint HandyPay switched off (a URL that stopped answering) can sit beside the
        // working one: it is the working one that says whether events arrive.
        const mine = endpoints.filter((endpoint) =>
          endpoint.url.includes('/integrations/handypay/webhook'),
        );
        const ours = mine.find((endpoint) => endpoint.isActive) ?? mine[0];
        webhook = ours
          ? {
              registered: true,
              active: ours.isActive,
              consecutiveFailures: ours.consecutiveFailures,
            }
          : { registered: false, active: false, consecutiveFailures: 0 };
        if (!ours) problems.push('No hay un webhook registrado en HandyPay para BillingSoft.');
        else if (!ours.isActive)
          problems.push(
            'El webhook de HandyPay fue desactivado (10 fallos seguidos): vuelva a registrarlo.',
          );
        else if (ours.consecutiveFailures > 0)
          problems.push(
            `El webhook de HandyPay lleva ${ours.consecutiveFailures} entrega(s) fallida(s) seguida(s).`,
          );
      } catch (err) {
        problems.push('No se pudieron consultar los webhooks de HandyPay.');
        logger.warn({ err }, 'HandyPay webhook check failed');
      }
      const stuck = await ProviderEventModel.countDocuments({
        status: { $in: ['unmatched', 'failed'] },
      });
      if (stuck > 0) problems.push(`${stuck} evento(s) de HandyPay necesitan revisión.`);
      return { enabled: true, mode: apiKeyMode ?? null, account, webhook, problems };
    },

    /** The daily check: emails the problems it found, if any. */
    async healthCheck(): Promise<CollectionHealth> {
      const health = await this.health();
      if (health.problems.length > 0) {
        await alertOperators('Revisión diaria de HandyPay: hay problemas', health.problems);
      }
      return health;
    },
  };
}

export type Collections = ReturnType<typeof createCollections>;
export { keyMode };
