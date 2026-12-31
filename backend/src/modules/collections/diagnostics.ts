import {
  type CardSubscriptionsResponse,
  type CollectionHealth,
  type DiagnosticCheck,
  type DiagnosticSeverity,
  type DiagnosticsResponse,
  type EventLogItem,
  type EventLogResponse,
  type OrganizationDiagnostic,
} from '@billingsoft/shared';
import { Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { BillingCharge } from '../billing/billingCharge.model';
import { BillingPayment } from '../billing/billingPayment.model';
import { pesos } from '../billing/chargeMath';
import type { IssuerResolver } from '../billing/issuer';
import { Organization } from '../organizations/organization.model';
import { currentPrices } from '../billing/planPrices';
import { isFreePlan } from '../subscriptions/billing';
import { accessOf } from '../subscriptions/entitlement';
import { CollectionMandate } from './collectionMandate.model';
import { RENEWAL_CHARGED_AFTER_MS } from './collections.service';
import { eventEnvelopeSchema, readEvent, WEBHOOK_EVENTS, type Fact } from './events';
import { PackOrder } from './packOrder.model';
import { ProviderEventModel, type ProviderEventAttributes } from './providerEvent.model';
import { ProviderError, type CollectionProvider } from './provider';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The job that confirms renewals runs every hour. */
const CONFIRMED_WITHIN_MS = 2 * HOUR_MS;
/** A term ends at midnight, and HandyPay charges at the time of day the card was entered. */
const MISSED_RENEWAL_AFTER_MS = DAY_MS + RENEWAL_CHARGED_AFTER_MS + CONFIRMED_WITHIN_MS;

export interface DiagnosticsDependencies {
  logger: Logger;
  now: () => Date;
  provider?: CollectionProvider;
  apiKeyMode?: 'test' | 'live';
  issuer: Pick<IssuerResolver, 'resolve'>;
  /** `SUBSCRIPTION_ENFORCEMENT`. */
  enforced: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const idOf = (value: unknown): string | undefined =>
  str(value) ?? (isObj(value) ? str(value.id) : undefined);
const iso = (seconds: unknown): string | undefined => {
  const value = num(seconds);
  return value ? new Date(value * 1000).toISOString() : undefined;
};

/** The object an event is about, whether HandyPay wraps it in `data.object` or sends it as `data`. */
function objectOf(payload: unknown): Obj {
  if (!isObj(payload) || !isObj(payload.data)) return {};
  return isObj(payload.data.object) ? payload.data.object : payload.data;
}

/**
 * The values of an event that explain it, and nothing else: ids, states, amounts and dates. The
 * payload also holds a name, an email and the card's brand and last digits; none of that leaves here.
 */
export function factsOf(payload: unknown): EventLogItem['facts'] {
  const object = objectOf(payload);
  const facts: EventLogItem['facts'] = {};
  const put = (key: string, value: string | number | boolean | null | undefined) => {
    if (value !== undefined) facts[key] = value;
  };
  for (const key of ['object', 'status', 'mode', 'payment_status', 'currency'] as const) {
    put(key, str(object[key]));
  }
  put('id', str(object.id));
  for (const key of ['invoice', 'latest_invoice', 'payment_intent', 'subscription', 'customer']) {
    put(key, object[key] === null ? null : idOf(object[key]));
  }
  for (const key of [
    'amount',
    'amount_total',
    'amount_paid',
    'amount_due',
    'amount_refunded',
  ] as const) {
    put(key, num(object[key]));
  }
  for (const key of ['cancel_at_period_end', 'refunded', 'paid', 'livemode'] as const) {
    if (typeof object[key] === 'boolean') put(key, object[key]);
  }
  put('trial_end', object.trial_end === null ? null : iso(object.trial_end));
  put('canceled_at', iso(object.canceled_at));
  const items: unknown = isObj(object.items) ? object.items.data : undefined;
  const item: unknown = Array.isArray(items) ? (items[0] as unknown) : undefined;
  if (isObj(item)) {
    put('period_start', iso(item.current_period_start));
    put('period_end', iso(item.current_period_end));
    put('quantity', num(item.quantity));
    if (isObj(item.price)) put('unit_amount', num(item.price.unit_amount));
  }
  if (isObj(object.metadata)) {
    for (const key of ['organizationId', 'mandateId', 'orderId', 'chargeId', 'kind']) {
      put(`metadata.${key}`, str(object.metadata[key]));
    }
  }
  return facts;
}

/** `a.b: number`, `a.c[]: string`: where a payload has something and what kind, never what. */
export function shapeOf(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.length === 0 ? [`${path}[]: empty`] : shapeOf(value[0], `${path}[]`);
  }
  if (isObj(value)) {
    return Object.entries(value).flatMap(([key, inner]) =>
      shapeOf(inner, path ? `${path}.${key}` : key),
    );
  }
  return [`${path}: ${value === null ? 'null' : typeof value}`];
}

/** What an event says, in a line an operator reads. */
export function summaryOf(fact: Fact, type: string): string {
  switch (fact.kind) {
    case 'payment_received':
      return `Pago de ${pesos(fact.amountCents / 100)} de la factura ${fact.invoiceRef ?? fact.paymentRef}.`;
    case 'payment_failed':
      return 'No se pudo cobrar la tarjeta de una suscripción.';
    case 'checkout_completed': {
      const paid = fact.invoice
        ? ` Cobró ${pesos(fact.invoice.amountCents / 100)} (factura ${fact.invoice.ref}).`
        : fact.payment
          ? ` Cobró ${pesos(fact.payment.amountCents / 100)}.`
          : fact.paid
            ? ''
            : ' Sin pago confirmado.';
      return `${fact.mode === 'subscription' ? 'Suscripción' : 'Pago único'} completado.${paid}`;
    }
    case 'subscription_changed': {
      const period = fact.period
        ? ` Período de ${pesos(fact.period.amountCents / 100)} (factura ${fact.period.invoiceRef}).`
        : '';
      return `La suscripción ${fact.subscriptionId} ahora está «${fact.status}».${period}`;
    }
    case 'refunded':
      return `Reembolso${fact.amountRefundedCents ? ` de ${pesos(fact.amountRefundedCents / 100)}` : ''}.`;
    case 'dispute':
      return fact.stage === 'opened' ? 'Se abrió una disputa.' : 'Se cerró una disputa.';
    case 'unreadable':
      return `No se pudo leer: ${fact.reason}`;
    case 'ignored':
      return `Evento ${type} que BillingSoft no usa.`;
  }
}

const check = (
  id: string,
  area: DiagnosticCheck['area'],
  severity: DiagnosticSeverity,
  title: string,
  detail: string,
  extra: Pick<DiagnosticCheck, 'hint' | 'organizations'> = {},
): DiagnosticCheck => ({ id, area, severity, title, detail, ...extra });

const ISSUER_STATES: Record<string, string> = {
  not_configured:
    'Falta DGII_DIRECTORY_RNC en el servidor: BillingSoft no sabe de qué organización emitir sus e-CF.',
  not_found: 'No existe una organización con el RNC de BillingSoft.',
  inactive: 'La organización emisora de BillingSoft está inactiva.',
  not_production:
    'La organización emisora no está en producción (ambiente ecf): sus e-CF no serían reales.',
  no_certificate: 'La organización emisora no tiene un certificado activo y vigente.',
};

/**
 * The console's way of finding out whether HandyPay and BillingSoft agree. Everything here only
 * reads: it asks HandyPay for an account and a subscription at most, changes nothing, and what it
 * returns holds no secret or personal data, so an operator can paste it into a ticket.
 */
export function createCollectionDiagnostics({
  logger,
  now,
  provider,
  apiKeyMode,
  issuer,
  enforced,
}: DiagnosticsDependencies) {
  const names = async (ids: Types.ObjectId[]): Promise<Map<string, string>> => {
    const unique = [...new Set(ids.map(String))];
    const rows = await Organization.find({ _id: { $in: unique } }).select('razonSocial');
    return new Map(rows.map((row) => [String(row._id), row.razonSocial]));
  };

  /** What BillingSoft did with each payment an event named, found by the references it carries. */
  async function resultsOf(
    events: ProviderEventAttributes[],
  ): Promise<Map<string, EventLogItem['result']>> {
    const refsOf = new Map<ProviderEventAttributes, string[]>();
    for (const event of events) {
      const facts = factsOf(event.payload);
      const refs = [facts.invoice, facts.latest_invoice, facts.payment_intent, facts.id].filter(
        (ref): ref is string => typeof ref === 'string',
      );
      if (event.type.startsWith('checkout.') && typeof facts.id === 'string') refs.push(facts.id);
      refsOf.set(event, refs);
    }
    const all = [...new Set([...refsOf.values()].flat())];
    if (all.length === 0) return new Map();
    const payments = await BillingPayment.find({
      $or: [{ 'provider.paymentRef': { $in: all } }, { 'provider.invoiceRef': { $in: all } }],
    });
    const charges = await BillingCharge.find({
      _id: { $in: payments.map((payment) => payment.chargeId) },
    }).select('number');
    const chargeNumber = new Map(charges.map((charge) => [String(charge._id), charge.number]));
    const results = new Map<string, EventLogItem['result']>();
    for (const [event, refs] of refsOf) {
      const payment = payments.find(
        (candidate) =>
          refs.includes(candidate.provider?.paymentRef ?? '') ||
          refs.includes(candidate.provider?.invoiceRef ?? ''),
      );
      if (!payment) continue;
      results.set(String(event.eventId), {
        ...(chargeNumber.get(String(payment.chargeId)) && {
          charge: chargeNumber.get(String(payment.chargeId)),
        }),
        payment: String(payment._id),
        paymentStatus: payment.status,
        ...(payment.ecf?.encf && { ecf: payment.ecf.encf }),
        ...(payment.ecfError && { ecfError: payment.ecfError }),
      });
    }
    return results;
  }

  /** The Organization an event is about: named in its metadata, or owner of its subscription. */
  async function organizationsOf(
    events: ProviderEventAttributes[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const direct = new Map<string, string>();
    const bySubscription = new Map<string, string>();
    for (const event of events) {
      const facts = factsOf(event.payload);
      const organizationId = facts['metadata.organizationId'];
      if (typeof organizationId === 'string' && Types.ObjectId.isValid(organizationId)) {
        direct.set(event.eventId, organizationId);
      } else {
        const subscription =
          typeof facts.subscription === 'string'
            ? facts.subscription
            : facts.object === 'subscription'
              ? (facts.id as string | undefined)
              : undefined;
        if (subscription) bySubscription.set(event.eventId, subscription);
      }
    }
    if (bySubscription.size > 0) {
      const mandates = await CollectionMandate.find({
        hpSubscriptionId: { $in: [...new Set(bySubscription.values())] },
      }).select('hpSubscriptionId organizationId');
      for (const [eventId, subscription] of bySubscription) {
        const mandate = mandates.find((row) => row.hpSubscriptionId === subscription);
        if (mandate) direct.set(eventId, String(mandate.organizationId));
      }
    }
    const nameOf = await names([...direct.values()].map((id) => new Types.ObjectId(id)));
    const found = new Map<string, { id: string; name: string }>();
    for (const [eventId, id] of direct) {
      const name = nameOf.get(id);
      if (name) found.set(eventId, { id, name });
    }
    return found;
  }

  async function logItems(events: ProviderEventAttributes[]): Promise<EventLogItem[]> {
    const [results, organizations] = await Promise.all([
      resultsOf(events),
      organizationsOf(events),
    ]);
    return events.map((event) => {
      const envelope = eventEnvelopeSchema.safeParse(event.payload);
      const summary = envelope.success
        ? summaryOf(readEvent(envelope.data, event.receivedAt), event.type)
        : 'El evento no tiene el formato esperado.';
      const organization = organizations.get(event.eventId);
      const result = results.get(event.eventId);
      return {
        id: String((event as unknown as { _id: Types.ObjectId })._id),
        eventId: event.eventId,
        type: event.type,
        status: event.status,
        ...(event.problem && { problem: event.problem }),
        attempts: event.attempts,
        receivedAt: event.receivedAt.toISOString(),
        ...(event.processedAt && { processedAt: event.processedAt.toISOString() }),
        summary,
        ...(organization && { organization }),
        ...(result && { result }),
        facts: factsOf(event.payload),
        shape: shapeOf(event.payload),
      };
    });
  }

  /** The events that concern one Organization: by its metadata, its subscription and its payments. */
  async function eventFilterOf(organizationId: Types.ObjectId): Promise<Obj> {
    const [mandates, orders, charges] = await Promise.all([
      CollectionMandate.find({ organizationId }).select('hpSubscriptionId checkoutSessionId'),
      PackOrder.find({ organizationId }).select('checkoutSessionId'),
      BillingCharge.find({ organizationId, externalKey: { $exists: true } }).select('_id'),
    ]);
    const payments = await BillingPayment.find({
      chargeId: { $in: charges.map((charge) => charge._id) },
    }).select('provider');
    const ids = [
      ...mandates.flatMap((row) => [row.hpSubscriptionId, row.checkoutSessionId]),
      ...orders.map((row) => row.checkoutSessionId),
    ].filter((id): id is string => !!id);
    const refs = payments
      .flatMap((payment) => [payment.provider?.paymentRef, payment.provider?.invoiceRef])
      .filter((ref): ref is string => !!ref);
    const key = String(organizationId);
    return {
      $or: [
        { 'payload.data.metadata.organizationId': key },
        { 'payload.data.object.metadata.organizationId': key },
        { 'payload.data.id': { $in: [...ids, ...refs] } },
        { 'payload.data.object.id': { $in: [...ids, ...refs] } },
        { 'payload.data.subscription': { $in: ids } },
        { 'payload.data.object.subscription': { $in: ids } },
        { 'payload.data.payment_intent': { $in: refs } },
        { 'payload.data.object.payment_intent': { $in: refs } },
        { 'payload.data.invoice': { $in: refs } },
        { 'payload.data.object.invoice': { $in: refs } },
      ],
    };
  }

  return {
    /** The checks: what must be true for card collection to work, and whether it is. */
    async run(
      health: () => Promise<Pick<CollectionHealth, 'account' | 'webhook'>>,
    ): Promise<DiagnosticsResponse> {
      const at = now();
      const checks: DiagnosticCheck[] = [];
      const mode = apiKeyMode ?? null;

      // ─── Configuration ───
      if (!provider) {
        checks.push(
          check(
            'enabled',
            'configuration',
            'fail',
            'HandyPay está apagado',
            'HANDYPAY_ENABLED no es true en este servidor: nadie puede pagar con tarjeta.',
            {
              hint: 'Actívelo en Render (HANDYPAY_ENABLED=true) con la llave y el secreto del webhook.',
            },
          ),
        );
      } else {
        checks.push(
          check(
            'enabled',
            'configuration',
            'ok',
            'HandyPay está encendido',
            'El cobro con tarjeta está disponible.',
          ),
        );
        checks.push(
          mode === 'live'
            ? check(
                'mode',
                'configuration',
                'ok',
                'Llave en modo producción',
                'Los cobros son reales.',
              )
            : check(
                'mode',
                'configuration',
                'warn',
                'Llave de pruebas',
                'Los cobros son de prueba: no llega dinero real.',
                { hint: 'En producción use la llave hp_live_.' },
              ),
        );
        const snapshot = await health().catch((err: unknown) => {
          logger.warn({ err }, 'HandyPay health check failed');
          return null;
        });
        if (!snapshot?.account) {
          checks.push(
            check(
              'account',
              'configuration',
              'fail',
              'No se pudo consultar la cuenta de HandyPay',
              'La llave no respondió.',
              {
                hint: 'Revise que HANDYPAY_API_KEY sea la correcta y que HandyPay esté disponible.',
              },
            ),
          );
        } else if (!snapshot.account.chargesEnabled || !snapshot.account.payoutsEnabled) {
          checks.push(
            check(
              'account',
              'configuration',
              'fail',
              'La cuenta de HandyPay no está lista',
              `Cobros: ${snapshot.account.chargesEnabled ? 'sí' : 'NO'}. Pagos a su banco: ${snapshot.account.payoutsEnabled ? 'sí' : 'NO'}.`,
              { hint: 'Complete la verificación de la cuenta en el portal de HandyPay.' },
            ),
          );
        } else {
          checks.push(
            check(
              'account',
              'configuration',
              'ok',
              'La cuenta de HandyPay puede cobrar y recibir pagos',
              'chargesEnabled y payoutsEnabled.',
            ),
          );
        }
        const webhook = snapshot?.webhook;
        if (!webhook?.registered) {
          checks.push(
            check(
              'webhook',
              'webhook',
              'fail',
              'No hay webhook registrado',
              'HandyPay no tiene a dónde avisar.',
              {
                hint: 'Ejecute npm run handypay:register-webhook con la dirección pública de la API y guarde el secreto en HANDYPAY_WEBHOOK_SECRET.',
              },
            ),
          );
        } else if (!webhook.active) {
          checks.push(
            check(
              'webhook',
              'webhook',
              'fail',
              'El webhook fue desactivado',
              'HandyPay lo apaga tras 10 fallos seguidos.',
              {
                hint: 'Corrija lo que fallaba y vuelva a registrarlo.',
              },
            ),
          );
        } else if (webhook.consecutiveFailures > 0) {
          checks.push(
            check(
              'webhook',
              'webhook',
              'warn',
              'El webhook está fallando',
              `${webhook.consecutiveFailures} entrega(s) fallida(s) seguida(s).`,
              {
                hint: 'Mire los registros de la API en Render: la entrega llega pero no se acepta.',
              },
            ),
          );
        } else {
          checks.push(
            check('webhook', 'webhook', 'ok', 'El webhook está activo', 'Sin fallos seguidos.'),
          );
        }
      }

      const ready = await issuer.resolve();
      checks.push(
        ready.issuer.state === 'ready'
          ? check(
              'issuer',
              'payments',
              'ok',
              'BillingSoft puede emitir sus e-CF',
              `Emite desde ${ready.issuer.organization?.razonSocial}.`,
            )
          : check(
              'issuer',
              'payments',
              'fail',
              'BillingSoft no puede emitir sus e-CF',
              ISSUER_STATES[ready.issuer.state] ?? ready.issuer.state,
              {
                hint: 'Los pagos se guardan igual y el e-CF espera, pero estaría cobrando sin emitir comprobante.',
              },
            ),
      );
      checks.push(
        enforced
          ? check(
              'enforcement',
              'configuration',
              'info',
              'El bloqueo por falta de pago está encendido',
              'Una organización sin término pagado ni prueba no puede emitir.',
            )
          : check(
              'enforcement',
              'configuration',
              'info',
              'El bloqueo por falta de pago está apagado',
              'Nadie queda bloqueado por no pagar.',
              {
                hint: 'Enciéndalo (SUBSCRIPTION_ENFORCEMENT=true) solo cuando las organizaciones existentes estén resueltas.',
              },
            ),
      );

      // ─── What HandyPay has delivered ───
      const since = new Date(at.getTime() - 30 * DAY_MS);
      const seen = await ProviderEventModel.aggregate<{ _id: string; count: number; lastAt: Date }>(
        [
          // Another product's events on the shared account say nothing of BillingSoft's own flow.
          { $match: { receivedAt: { $gte: since }, foreign: { $ne: true } } },
          { $group: { _id: '$type', count: { $sum: 1 }, lastAt: { $max: '$receivedAt' } } },
          { $sort: { lastAt: -1 } },
        ],
      );
      const eventTypes = seen.map((row) => ({
        type: row._id,
        count: row.count,
        lastAt: row.lastAt.toISOString(),
        handled: (WEBHOOK_EVENTS as readonly string[]).includes(row._id),
      }));
      const lastEvent = seen.reduce<Date | null>(
        (latest, row) => (!latest || row.lastAt > latest ? row.lastAt : latest),
        null,
      );
      const active = await CollectionMandate.countDocuments({
        status: { $in: ['active', 'past_due'] },
      });
      if (!lastEvent) {
        checks.push(
          check(
            'events_seen',
            'webhook',
            provider ? 'warn' : 'info',
            'HandyPay aún no ha entregado ningún evento',
            'No hay eventos guardados en los últimos 30 días.',
            { hint: 'Haga una suscripción de prueba: debe llegar checkout.session.completed.' },
          ),
        );
      } else {
        const ago = Math.round((at.getTime() - lastEvent.getTime()) / HOUR_MS);
        checks.push(
          check(
            'events_seen',
            'webhook',
            active > 0 && at.getTime() - lastEvent.getTime() > 3 * DAY_MS ? 'warn' : 'ok',
            'HandyPay está entregando eventos',
            `El último llegó hace ${ago < 1 ? 'menos de una hora' : `${ago} hora(s)`}; ${seen.reduce((sum, row) => sum + row.count, 0)} en 30 días.`,
            active > 0 && at.getTime() - lastEvent.getTime() > 3 * DAY_MS
              ? {
                  hint: 'Hay suscripciones activas y hace días que no llega nada: compruebe el webhook.',
                }
              : {},
          ),
        );
      }
      const foreignCount = await ProviderEventModel.countDocuments({
        receivedAt: { $gte: since },
        foreign: true,
      });
      if (foreignCount > 0) {
        checks.push(
          check(
            'foreign_events',
            'webhook',
            'info',
            `${foreignCount} evento(s) de otro producto ignorados`,
            'La cuenta de HandyPay se comparte con otros productos: BillingSoft solo actúa sobre lo que creó (lleva la marca source=billingsoft o ya está en su base de datos) y deja pasar el resto sin más.',
          ),
        );
      }
      const seenTypes = new Set(seen.map((row) => row._id));
      const never = ['invoice.paid', 'invoice.payment_failed'].filter(
        (type) => !seenTypes.has(type),
      );
      if (never.length > 0 && lastEvent) {
        checks.push(
          check(
            'invoice_events',
            'webhook',
            'info',
            'HandyPay no ha enviado eventos de factura',
            `Nunca se ha recibido ${never.join(' ni ')}. HandyPay no avisa cuándo cobra una renovación: BillingSoft se lo pregunta unas horas después de que comienza cada período.`,
            {
              hint: 'Si un cobro fallido no se refleja, es la primera pista: pregunte a HandyPay si envía invoice.payment_failed.',
            },
          ),
        );
      }

      const stuck = await ProviderEventModel.find({
        $or: [
          { status: { $in: ['unmatched', 'failed'] } },
          { status: 'received', receivedAt: { $lt: new Date(at.getTime() - 10 * MINUTE_MS) } },
        ],
      })
        .sort({ receivedAt: -1 })
        .limit(5);
      const stuckCount = await ProviderEventModel.countDocuments({
        $or: [
          { status: { $in: ['unmatched', 'failed'] } },
          { status: 'received', receivedAt: { $lt: new Date(at.getTime() - 10 * MINUTE_MS) } },
        ],
      });
      checks.push(
        stuckCount === 0
          ? check(
              'stuck_events',
              'webhook',
              'ok',
              'Ningún evento está atascado',
              'Todo lo recibido se aplicó o se descartó.',
            )
          : check(
              'stuck_events',
              'webhook',
              'fail',
              `${stuckCount} evento(s) sin aplicar`,
              stuck.map((event) => `${event.type}: ${event.problem ?? 'sin detalle'}`).join(' · '),
              {
                hint: 'Ábralos en el registro de eventos: cada uno dice qué falta. El dinero no se pierde.',
              },
            ),
      );

      // ─── Subscriptions ───
      const mandates = await CollectionMandate.find({
        status: { $in: ['pending', 'active', 'past_due'] },
      });
      const orgNames = await names(mandates.map((mandate) => mandate.organizationId));
      const label = (mandate: { organizationId: Types.ObjectId }) => ({
        id: String(mandate.organizationId),
        name: orgNames.get(String(mandate.organizationId)) ?? String(mandate.organizationId),
      });

      const abandoned = mandates.filter(
        (mandate) =>
          mandate.status === 'pending' && at.getTime() - mandate.createdAt.getTime() > HOUR_MS,
      );
      checks.push(
        abandoned.length === 0
          ? check(
              'pending_mandates',
              'subscriptions',
              'ok',
              'Ninguna suscripción quedó a medias',
              'No hay organizaciones esperando confirmar la tarjeta desde hace más de una hora.',
            )
          : check(
              'pending_mandates',
              'subscriptions',
              'warn',
              `${abandoned.length} suscripción(es) sin confirmar`,
              'Se enviaron a HandyPay y no volvió la confirmación.',
              {
                hint: 'Pudo abandonar el pago, o el evento no llegó. Si en HandyPay sí aparece cobrado, es un fallo del webhook.',
                organizations: abandoned.map(label),
              },
            ),
      );

      const unpaid = mandates.filter(
        (mandate) =>
          mandate.status === 'active' &&
          mandate.paidPeriods === 0 &&
          at.getTime() - mandate.createdAt.getTime() > 30 * MINUTE_MS,
      );
      checks.push(
        unpaid.length === 0
          ? check(
              'active_unpaid',
              'subscriptions',
              'ok',
              'Toda suscripción activa tiene su primer pago',
              'No hay suscripciones activas sin un cobro registrado.',
            )
          : check(
              'active_unpaid',
              'subscriptions',
              'fail',
              `${unpaid.length} suscripción(es) activa(s) sin pago registrado`,
              'HandyPay la activó pero BillingSoft no registró el cobro.',
              {
                hint: 'Inspecciónela: compara con HandyPay y muestra el evento que lo debió traer.',
                organizations: unpaid.map(label),
              },
            ),
      );

      const orgRows = await Organization.find({
        _id: { $in: mandates.filter((m) => m.status !== 'pending').map((m) => m.organizationId) },
      }).select('term');
      const overdue = mandates.filter((mandate) => {
        if (mandate.status !== 'active') return false;
        const org = orgRows.find((row) => String(row._id) === String(mandate.organizationId));
        return (
          !!org?.term &&
          !org.term.canceledAt &&
          at.getTime() - org.term.paidThrough.getTime() > MISSED_RENEWAL_AFTER_MS
        );
      });
      checks.push(
        overdue.length === 0
          ? check(
              'missed_renewals',
              'subscriptions',
              'ok',
              'Ninguna renovación se ha perdido',
              'Todo término pagado sigue vigente o ya se renovó.',
            )
          : check(
              'missed_renewals',
              'subscriptions',
              'fail',
              `${overdue.length} renovación(es) esperada(s) sin registrar`,
              'El término pagado terminó y BillingSoft no pudo confirmar el cobro que lo renueva.',
              {
                hint: 'Inspecciónela: el monto puede no coincidir, o HandyPay no respondió cuando se le preguntó.',
                organizations: overdue.map(label),
              },
            ),
      );

      const pastDue = mandates.filter((mandate) => mandate.status === 'past_due');
      checks.push(
        pastDue.length === 0
          ? check(
              'past_due',
              'subscriptions',
              'ok',
              'Ninguna tarjeta está vencida',
              'No hay cobros rechazados pendientes.',
            )
          : check(
              'past_due',
              'subscriptions',
              'warn',
              `${pastDue.length} tarjeta(s) con el cobro rechazado`,
              'Se les avisó para que actualicen la tarjeta; tienen unos días de gracia.',
              { organizations: pastDue.map(label) },
            ),
      );

      // ─── Payments ───
      const waiting = await BillingPayment.find({
        source: 'handypay',
        status: 'recorded',
        ecf: { $exists: false },
        createdAt: { $lt: new Date(at.getTime() - 10 * MINUTE_MS) },
      }).select('chargeId ecfError amount');
      checks.push(
        waiting.length === 0
          ? check(
              'ecf_pending',
              'payments',
              'ok',
              'Todo pago con tarjeta tiene su e-CF',
              'No hay pagos de HandyPay esperando comprobante.',
            )
          : check(
              'ecf_pending',
              'payments',
              'fail',
              `${waiting.length} pago(s) sin e-CF`,
              waiting
                .slice(0, 3)
                .map(
                  (payment) =>
                    `${pesos(payment.amount)}: ${payment.ecfError ?? 'sin error registrado'}`,
                )
                .join(' · '),
              {
                hint: 'Ábralos en Pagos: allí se reintenta la emisión. Lo común es el certificado, las secuencias o DGII.',
              },
            ),
      );

      const orders = await PackOrder.countDocuments({
        status: 'pending',
        createdAt: {
          $lt: new Date(at.getTime() - HOUR_MS),
          $gt: new Date(at.getTime() - 3 * DAY_MS),
        },
      });
      checks.push(
        orders === 0
          ? check(
              'pack_orders',
              'payments',
              'ok',
              'Ninguna compra de transacciones quedó pendiente',
              'No hay compras sin acreditar de los últimos 3 días.',
            )
          : check(
              'pack_orders',
              'payments',
              'info',
              `${orders} compra(s) de transacciones sin pago`,
              'Alguien abrió el pago y no lo completó, o el evento no llegó.',
              {
                hint: 'Suele ser un pago abandonado. Si HandyPay sí lo cobró, busque el evento en el registro.',
              },
            ),
      );

      return {
        generatedAt: at.toISOString(),
        mode,
        enforced,
        checks,
        eventTypes,
      };
    },

    /** The log of deliveries, newest first, optionally of one Organization. */
    async events(filter: {
      status?: string;
      type?: string;
      organizationId?: string;
      before?: Date;
      limit?: number;
    }): Promise<EventLogResponse> {
      const limit = Math.min(filter.limit ?? 30, 100);
      const query: Obj = {
        ...(filter.status && { status: filter.status }),
        ...(filter.type && { type: filter.type }),
        ...(filter.before && { receivedAt: { $lt: filter.before } }),
        ...(filter.organizationId &&
          Types.ObjectId.isValid(filter.organizationId) &&
          (await eventFilterOf(new Types.ObjectId(filter.organizationId)))),
      };
      const [rows, types] = await Promise.all([
        ProviderEventModel.find(query)
          .sort({ receivedAt: -1 })
          .limit(limit + 1),
        ProviderEventModel.distinct('type') as Promise<string[]>,
      ]);
      const page = rows.slice(0, limit).map((row) => row.toObject() as ProviderEventAttributes);
      return {
        items: await logItems(page),
        types: types.sort(),
        hasMore: rows.length > limit,
      };
    },

    /** The Organizations that keep a card, to pick one to inspect. */
    async subscriptions(): Promise<CardSubscriptionsResponse> {
      const mandates = await CollectionMandate.find().sort({ createdAt: -1 }).limit(100);
      const ids = mandates.map((mandate) => mandate.organizationId);
      const [nameOf, organizations] = await Promise.all([
        names(ids),
        Organization.find({ _id: { $in: ids } }).select('term'),
      ]);
      return {
        items: mandates.map((mandate) => ({
          organizationId: String(mandate.organizationId),
          name: nameOf.get(String(mandate.organizationId)) ?? String(mandate.organizationId),
          status: mandate.status,
          billingInterval: mandate.billingInterval,
          amount: mandate.amount,
          paidPeriods: mandate.paidPeriods,
          paidThrough:
            organizations
              .find((org) => String(org._id) === String(mandate.organizationId))
              ?.term?.paidThrough.toISOString() ?? null,
          createdAt: mandate.createdAt.toISOString(),
        })),
      };
    },

    /** Both ends of one Organization's subscription, and where they disagree. */
    async organization(organizationId: string): Promise<OrganizationDiagnostic> {
      if (!Types.ObjectId.isValid(organizationId)) {
        throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      }
      const id = new Types.ObjectId(organizationId);
      const organization = await Organization.findById(id);
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      const at = now();
      const mandate = await CollectionMandate.findOne({ organizationId: id }).sort({
        createdAt: -1,
      });
      const charges = await BillingCharge.find({
        organizationId: id,
        kind: { $in: ['subscription', 'pack'] },
      })
        .sort({ createdAt: -1 })
        .limit(15);
      const payments = await BillingPayment.find({
        chargeId: { $in: charges.map((charge) => charge._id) },
      });

      let hpSubscription: OrganizationDiagnostic['handypay']['subscription'] = null;
      let periodStart: Date | undefined;
      const handypay: OrganizationDiagnostic['handypay'] = { asked: false, subscription: null };
      if (provider && mandate?.hpSubscriptionId) {
        handypay.asked = true;
        try {
          const sub = await provider.getSubscription(mandate.hpSubscriptionId);
          periodStart = sub.currentPeriodStart;
          hpSubscription = {
            id: sub.id,
            status: sub.status,
            amount: sub.amountCents === undefined ? null : sub.amountCents / 100,
            interval: sub.interval ?? null,
            currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          };
          handypay.subscription = hpSubscription;
        } catch (err) {
          handypay.error =
            err instanceof ProviderError
              ? `HandyPay respondió ${err.status}${err.code ? ` (${err.code})` : ''}: ${err.message}`
              : 'No se pudo consultar a HandyPay.';
        }
      }

      const term = organization.term ?? null;
      const findings: DiagnosticCheck[] = [];
      const finding = (
        id: string,
        severity: DiagnosticSeverity,
        title: string,
        detail: string,
        hint?: string,
      ) => findings.push(check(id, 'comparison', severity, title, detail, hint ? { hint } : {}));

      if (!mandate) {
        finding(
          'no_mandate',
          'info',
          'Esta organización no ha iniciado una suscripción con tarjeta',
          'No hay registro de que haya sido enviada a HandyPay.',
        );
      } else if (!mandate.hpSubscriptionId) {
        finding(
          'no_subscription',
          mandate.status === 'pending' ? 'info' : 'fail',
          'BillingSoft no conoce la suscripción de HandyPay',
          mandate.status === 'pending'
            ? 'Se envió a HandyPay y no ha vuelto la confirmación.'
            : 'La suscripción está marcada activa pero sin su identificador de HandyPay.',
          'Busque el evento checkout.session.completed de esta organización en el registro.',
        );
      }
      if (mandate && handypay.error) {
        finding(
          'handypay_unreachable',
          'warn',
          'No se pudo consultar la suscripción en HandyPay',
          handypay.error,
        );
      }
      if (mandate && hpSubscription) {
        const expected: Record<string, string[]> = {
          active: ['active', 'trialing'],
          past_due: ['past_due', 'unpaid', 'incomplete'],
          canceled: ['canceled', 'incomplete_expired'],
          pending: ['active', 'trialing', 'incomplete'],
        };
        if (!expected[mandate.status]?.includes(hpSubscription.status)) {
          finding(
            'status',
            'fail',
            'El estado no coincide',
            `BillingSoft: ${mandate.status}. HandyPay: ${hpSubscription.status}.`,
            'Falta un evento customer.subscription.updated, o no se entendió.',
          );
        }
        if (
          hpSubscription.amount !== null &&
          Math.round(hpSubscription.amount * 100) !== Math.round(mandate.amount * 100)
        ) {
          finding(
            'amount',
            'fail',
            'El monto no coincide',
            `BillingSoft acordó ${pesos(mandate.amount)} y HandyPay cobra ${pesos(hpSubscription.amount)}.`,
            'HandyPay cobraría un monto distinto al que BillingSoft factura.',
          );
        }
        if (hpSubscription.currentPeriodEnd && term && !term.canceledAt) {
          const days =
            Math.abs(
              new Date(hpSubscription.currentPeriodEnd).getTime() - term.paidThrough.getTime(),
            ) / DAY_MS;
          if (days > 1.5) {
            const charging =
              mandate.status === 'active' &&
              !!periodStart &&
              at.getTime() - periodStart.getTime() < RENEWAL_CHARGED_AFTER_MS + CONFIRMED_WITHIN_MS;
            finding(
              'period',
              charging ? 'info' : 'warn',
              charging ? 'La renovación se está cobrando' : 'La fecha de renovación no coincide',
              `BillingSoft tiene pagado hasta ${term.paidThrough.toISOString().slice(0, 10)} y HandyPay renueva el ${hpSubscription.currentPeriodEnd.slice(0, 10)}.`,
              charging
                ? 'Se registra sola unas horas después de que comienza el período.'
                : 'Si HandyPay ya renovó y BillingSoft no, el cobro no se pudo confirmar: revise el monto.',
            );
          }
        }
        if (hpSubscription.cancelAtPeriodEnd && !term?.canceledAt) {
          finding(
            'cancel',
            'warn',
            'HandyPay la tiene por cancelar y BillingSoft no',
            'cancel_at_period_end está activo en HandyPay.',
            'Se canceló desde HandyPay o su portal: BillingSoft no lo registró.',
          );
        }
        if (!findings.some((item) => item.severity === 'fail' || item.severity === 'warn')) {
          finding(
            'agree',
            'ok',
            'BillingSoft y HandyPay coinciden',
            `Estado ${hpSubscription.status}, monto y fecha de renovación en acuerdo.`,
          );
        }
      }
      if (mandate?.status === 'active' && mandate.paidPeriods === 0) {
        finding(
          'first_payment',
          'fail',
          'Activa pero sin ningún cobro registrado',
          'Se activó la suscripción y BillingSoft no tiene el pago.',
          'El checkout.session.completed debía traer la factura y el monto: mire sus datos en el registro.',
        );
      }
      for (const charge of charges) {
        const payment = payments.find((row) => String(row.chargeId) === String(charge._id));
        if (payment?.status === 'recorded' && !payment.ecf) {
          finding(
            `ecf_${charge.number}`,
            'fail',
            `El cobro ${charge.number} se pagó y no tiene e-CF`,
            payment.ecfError ?? 'Sin error registrado: todavía se está emitiendo.',
            'Se reintenta desde Pagos.',
          );
        }
      }

      const access = accessOf(organization, at, isFreePlan(organization, await currentPrices()));
      const events = await this.events({ organizationId, limit: 20 });
      return {
        generatedAt: at.toISOString(),
        organization: {
          id: String(organization._id),
          name: organization.razonSocial,
          plan: organization.plan,
          environment: organization.ambiente,
          access: access.lockedReason ? `${access.status} (${access.lockedReason})` : access.status,
        },
        billingsoft: {
          mandate: mandate
            ? {
                status: mandate.status,
                amount: mandate.amount,
                billingInterval: mandate.billingInterval,
                paidPeriods: mandate.paidPeriods,
                subscriptionId: mandate.hpSubscriptionId ?? null,
                createdAt: mandate.createdAt.toISOString(),
                pastDueSince: mandate.pastDueSince?.toISOString() ?? null,
              }
            : null,
          term: term
            ? {
                anchorAt: term.anchorAt.toISOString(),
                paidThrough: term.paidThrough.toISOString(),
                periods: term.periods,
                canceledAt: term.canceledAt?.toISOString() ?? null,
              }
            : null,
          trialEndsAt: organization.trialEndsAt?.toISOString() ?? null,
          packBalance: organization.packBalance,
          charges: charges.map((charge) => {
            const payment = payments.find((row) => String(row.chargeId) === String(charge._id));
            return {
              number: charge.number,
              kind: charge.kind,
              status: charge.status,
              total: charge.total,
              createdAt: charge.createdAt.toISOString(),
              payment: payment
                ? {
                    status: payment.status,
                    amount: payment.amount,
                    paymentRef: payment.provider?.paymentRef ?? null,
                    ecf: payment.ecf?.encf ?? null,
                    ecfError: payment.ecfError ?? null,
                  }
                : null,
            };
          }),
        },
        handypay,
        findings,
        events: events.items,
      };
    },
  };
}

export type CollectionDiagnostics = ReturnType<typeof createCollectionDiagnostics>;
