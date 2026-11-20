import {
  overageAmountOf,
  overageUnitPriceOf,
  pricedPlanOf,
  termsOf,
  type CheckoutQuoteResponse,
  type CollectionHealth,
  type BillingTax,
  type BillingInterval,
  type CollectionIneligibleReason,
  type PlanId,
  type MonthlyPrices,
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
import { currentPrices } from '../billing/planPrices';
import { scheduledPriceChange } from '../billing/priceChange.model';
import { billingRecipient } from '../billing/recipient';
import { getBillingSettings } from '../billing/settings';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { accessOf, graceEnd, termAfterPayment } from '../subscriptions/entitlement';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { cardQuote } from './cardPricing';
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
import { ProviderError, type CollectionProvider } from './provider';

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

  /** Tells whoever the billing settings name that something needs them. Never throws. */
  async function alertOperators(subject: string, paragraphs: string[]): Promise<void> {
    try {
      const { notifyEmail } = await getBillingSettings();
      if (!notifyEmail) return;
      await emailSender.send(
        brandedEmail(
          notifyEmail,
          subject,
          { preheader: subject, heading: subject, paragraphs },
          appOrigin,
        ),
      );
    } catch (err) {
      logger.warn({ err }, 'Could not email a collections alert');
    }
  }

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
    if (organization.billing?.manual) return 'manual';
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

  const pricesOf = (prices: {
    essential: number;
    pro: number;
    max: number;
    partner: number;
  }): MonthlyPrices => ({
    essential: prices.essential,
    pro: prices.pro,
    max: prices.max,
    partner: prices.partner,
  });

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
    if (!plan) throw new AppError(409, 'CONFLICT', 'Su plan no tiene un precio para cobrar.');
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

  /** Stops the automatic charges: the Organization keeps working until the term it paid ends. */
  async function cancel(organizationId: Types.ObjectId, by: string): Promise<void> {
    const processor = requireProvider();
    const mandates = await CollectionMandate.find({
      organizationId,
      status: { $in: ['pending', 'active', 'past_due'] },
    });
    if (mandates.length === 0)
      throw new AppError(404, 'NOT_FOUND', 'No hay una tarjeta registrada.');
    for (const mandate of mandates) {
      if (mandate.hpSubscriptionId) {
        try {
          await processor.cancelSubscription(mandate.hpSubscriptionId);
        } catch (err) {
          // Already gone at HandyPay is as good as canceled.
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
    // What it paid for keeps working to the day it ends, and then it stops (no grace: that is for a
    // renewal that failed). Nothing is refunded, and what it bought stays for when it returns.
    await Organization.updateOne(
      { _id: organizationId, term: { $exists: true } },
      { $set: { 'term.canceledAt': now() } },
    );
    logger.info(
      { audit: 'collection.canceled', organization: String(organizationId), actor: by },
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
    const { status: access } = accessOf(organization, now());
    if (access === 'trial' || access === 'locked') {
      throw new AppError(
        409,
        'CONFLICT',
        'Suscríbase a un plan para comprar transacciones adicionales.',
      );
    }
    const mandate = await liveMandate(organizationId);
    const monthlyPrice = mandate?.snapshot.monthlyPrice ?? (await currentPrices())[priced];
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
   * A HandyPay link to pay what is owed on `chargeId`, by card. The amount is the balance now; the
   * charge id travels with the payment, so the money lands on this charge and no other.
   * `organizationId` limits it to an Organization's own charge (404 for another's, like any
   * resource of another Organization).
   */
  async function payLink(
    chargeId: Types.ObjectId,
    organizationId?: Types.ObjectId,
  ): Promise<{
    url: string;
    organization: OrganizationDocument;
    charge: HydratedDocument<{ number: string; period: string; balance: number }>;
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
    try {
      const session = await processor.createPaymentCheckout({
        amountCents: toCents(charge.balance),
        currency: CURRENCY,
        name: `Cobro ${charge.number} — ${periodLabelEs(charge.period)}`.slice(0, 120),
        ...(to && { customerEmail: to }),
        metadata: {
          ...SOURCE_METADATA,
          chargeId: String(charge._id),
          organizationId: String(charge.organizationId),
          kind: 'charge',
        },
        successUrl: subscriptionPage('?pago=ok'),
        cancelUrl: subscriptionPage('?pago=cancelado'),
      });
      return { url: session.url, organization, charge };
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
    payment: { paymentRef: string; invoiceRef?: string; amountCents: number; paidAt: Date },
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
    const amount = fromCents(payment.amountCents);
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

  // ─── Card payments become charges, terms and packs ────────────────────────────

  type PaymentFact = Extract<Fact, { kind: 'payment_received' }>;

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
        dueDate: dominicanDate(input.paidAt),
        createdBy: 'system:handypay',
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
   * issues its e-CF), and the term it pays for begins or is extended. Safe to run again for the
   * same payment, whatever stage a previous run reached.
   */
  async function settleTerm(mandate: MandateDocument, fact: PaymentFact): Promise<Outcome> {
    // Named by the invoice when there is one: the same payment can be reported twice, by the
    // checkout and by `invoice.paid`, with different payment references.
    const key = `hp:${fact.invoiceRef ?? fact.paymentRef}`;
    let charge = await BillingCharge.findOne({ externalKey: key });
    if (!charge) {
      const paid = fromCents(fact.amountCents);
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
        fact.paidAt,
        mandate.paidPeriods > 0 || mandate.continuesTerm,
      );
      const startsOn = addMonths(dominicanDate(next.anchorAt), periodMonths * (next.periods - 1));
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
        paidAt: fact.paidAt,
        term: {
          plan: mandate.snapshot.plan as PlanId,
          billingInterval: mandate.snapshot.billingInterval,
          ...(typeof mandate.snapshot.monthlyPrice === 'number' && {
            monthlyPrice: mandate.snapshot.monthlyPrice,
          }),
        },
      });
    }
    const outcome = await recordPayment(charge, fact);
    if (outcome.result === 'processed') await fulfilTerm(charge._id, mandate._id, fact.paidAt);
    return outcome;
  }

  /** Begins or extends the term a paid charge pays for, once. */
  async function fulfilTerm(
    chargeId: Types.ObjectId,
    mandateId: Types.ObjectId,
    paidAt: Date,
  ): Promise<void> {
    let activated: { organization: OrganizationDocument; amount: number } | undefined;
    await mongoose.connection.transaction(async (session) => {
      const charge = await BillingCharge.findOneAndUpdate(
        { _id: chargeId, fulfilledAt: { $exists: false } },
        { $set: { fulfilledAt: now() } },
        { session },
      );
      const mandate = await CollectionMandate.findById(mandateId).session(session);
      if (!charge?.term || !mandate) return;
      const organization = await Organization.findById(charge.organizationId).session(session);
      if (!organization) return;

      const periodMonths = charge.term.billingInterval === 'annual' ? 12 : 1;
      organization.set(
        'term',
        termAfterPayment(
          organization.term,
          periodMonths,
          paidAt,
          mandate.paidPeriods > 0 || mandate.continuesTerm,
        ),
      );
      organization.set({ plan: charge.term.plan, billingInterval: charge.term.billingInterval });
      // Paying ends the trial: what is paid for now is the subscription.
      organization.set('trialEndsAt', undefined);
      await organization.save({ session });
      if (typeof charge.term.monthlyPrice === 'number') {
        await Organization.updateOne(
          { _id: organization._id },
          { $set: { 'contract.monthlyPrice': charge.term.monthlyPrice } },
          { session },
        );
      }
      await CollectionMandate.updateOne(
        { _id: mandate._id },
        {
          $inc: { paidPeriods: 1 },
          $set: { status: 'active', dunningStage: 0, continuesTerm: false },
          $unset: { pastDueSince: 1 },
        },
        { session },
      );
      activated = { organization, amount: charge.total };
    });
    if (activated) {
      const { organization, amount } = activated;
      const term = organization.term;
      if (term) {
        await emailOrganization(organization, 'Su suscripción a BillingSoft está al día', {
          heading: 'Su suscripción está al día',
          paragraphs: [
            `Recibimos su pago de ${pesos(amount)}. Su plan está pagado hasta el ${dmy(addDays(dominicanDate(term.paidThrough), -1))}.`,
            `Se renovará automáticamente el ${dmy(dominicanDate(term.paidThrough))}, con la misma tarjeta, por el mismo monto. Le enviaremos el comprobante fiscal por este medio.`,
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
    // Renewing again: the cancellation no longer stands.
    await Organization.updateOne(
      { _id: mandate.organizationId, 'term.canceledAt': { $exists: true } },
      { $unset: { 'term.canceledAt': 1 } },
    );
    const previous = await CollectionMandate.find({
      organizationId: mandate.organizationId,
      status: { $in: ['active', 'past_due'] },
      _id: { $ne: mandate._id },
    });
    for (const old of previous) {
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
          return recordPayment(charge, fact);
        }
        // A subscription's invoice: a term was paid.
        const mandate = await mandateFor(fact);
        if (!mandate) {
          return {
            result: 'wait',
            problem: 'Aún no se sabe a qué organización pertenece esta suscripción.',
          };
        }
        if (mandate.status === 'pending' && fact.subscriptionId) {
          await activate(mandate, fact.subscriptionId, fact.customerId);
        }
        return settleTerm(mandate, fact);
      }

      case 'payment_failed': {
        const mandate = await mandateFor(fact);
        if (!mandate) return { result: 'wait', problem: 'Suscripción aún desconocida.' };
        if (mandate.status !== 'canceled') {
          await CollectionMandate.updateOne(
            { _id: mandate._id },
            { $set: { status: 'past_due', ...(!mandate.pastDueSince && { pastDueSince: now() }) } },
          );
          if (mandate.dunningStage < 1) await sendDunning(mandate._id, 1);
        }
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
          return recordPayment(charge, { ...payment, paidAt: event.receivedAt });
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
          return settleTerm(mandate, {
            kind: 'payment_received',
            paymentRef: fact.invoice.ref,
            invoiceRef: fact.invoice.ref,
            subscriptionId: fact.subscriptionId,
            ...(fact.customerId && { customerId: fact.customerId }),
            ...(fact.organizationId && { organizationId: fact.organizationId }),
            amountCents: fact.invoice.amountCents,
            ...(fact.invoice.currency && { currency: fact.invoice.currency }),
            paidAt: fact.invoice.paidAt,
          });
        }
        return { result: 'processed' };
      }

      case 'subscription_changed': {
        const mandate = await mandateFor(fact);
        // `created` may arrive before the checkout's own event: that one activates it.
        if (!mandate) return { result: 'ignored', problem: 'Suscripción aún no registrada.' };
        const mapped = SUBSCRIPTION_STATUS[fact.status];
        if (fact.renewal && mapped === 'active') {
          // Charged again by HandyPay: the term it pays for is made, or recognised when already made.
          const renewed = await settleTerm(mandate, {
            kind: 'payment_received',
            paymentRef: fact.renewal.invoiceRef,
            invoiceRef: fact.renewal.invoiceRef,
            subscriptionId: fact.subscriptionId,
            ...(fact.organizationId && { organizationId: fact.organizationId }),
            amountCents: fact.renewal.amountCents,
            ...(fact.renewal.currency && { currency: fact.renewal.currency }),
            paidAt: fact.renewal.paidAt,
          });
          if (renewed.result !== 'processed') return renewed;
        }
        if (!mapped || mapped === mandate.status) return { result: 'processed' };
        await CollectionMandate.updateOne(
          { _id: mandate._id },
          mapped === 'canceled'
            ? { $set: { status: 'canceled', canceledAt: now() } }
            : mapped === 'past_due'
              ? {
                  $set: {
                    status: 'past_due',
                    ...(!mandate.pastDueSince && { pastDueSince: now() }),
                  },
                }
              : {
                  $set: { status: mapped, dunningStage: 0 },
                  $unset: { pastDueSince: 1 },
                },
        );
        return { result: 'processed' };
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
    cancel,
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
      return charges.map((charge) => ({
        id: String(charge._id),
        number: charge.number,
        kind: charge.kind ?? 'monthly',
        period: charge.period,
        total: charge.total,
        balance: charge.balance,
        status: charge.status as 'open' | 'partial' | 'paid' | 'refunded',
        dueDate: charge.dueDate,
        overdue: charge.balance > 0 && charge.dueDate < today,
      }));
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
