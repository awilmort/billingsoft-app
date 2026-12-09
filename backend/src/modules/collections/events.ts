import { z } from 'zod';

/**
 * What a HandyPay webhook means to BillingSoft, in one place. HandyPay documents the events'
 * names and their envelope (`id`, `type`, `created`, `data`) but not the shape of `data`, which
 * follows Stripe's objects (it is Stripe underneath). This reads the fields BillingSoft needs
 * defensively, from `data.object` or `data`, and names what it understood as a `Fact`; an event
 * missing a field a fact needs is `unreadable`, kept and shown to an operator, never guessed at.
 *
 * Verify these readings against the sandbox's real payloads (`npm run handypay:probe`) before
 * going live: `fixtures/` holds the shapes this was written against.
 */

export const eventEnvelopeSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  created: z.number().optional(),
  data: z.unknown().optional(),
});
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

export type Fact =
  /** A card payment arrived: a subscription's invoice, or a pay link's payment. */
  | {
      kind: 'payment_received';
      /** Stable per payment: what makes a second delivery a no-op. */
      paymentRef: string;
      invoiceRef?: string;
      subscriptionId?: string;
      customerId?: string;
      /** Set when the payment is for one charge (a pay link). */
      chargeId?: string;
      organizationId?: string;
      amountCents: number;
      currency?: string;
      paidAt: Date;
    }
  | { kind: 'payment_failed'; subscriptionId?: string; organizationId?: string }
  | {
      kind: 'checkout_completed';
      sessionId: string;
      subscriptionId?: string;
      customerId?: string;
      organizationId?: string;
      /** A subscription session (card on file) or a one-off payment (pay link). */
      mode: 'subscription' | 'payment';
      paid: boolean;
      /**
       * A subscription charged when the card was entered (HandyPay sends no `invoice.paid` for that
       * first invoice, only this event): the payment it carries, named by its invoice.
       */
      invoice?: { ref: string; amountCents: number; currency?: string; paidAt: Date };
      /** For a payment session that is already paid: what it holds. */
      payment?: {
        paymentRef: string;
        chargeId?: string;
        /** What the pay link added to the charge's balance for the card's fee, in centavos. */
        cardFee?: { netCents: number; grossCents: number };
        /** A pack being bought (`PackOrder`). */
        orderId?: string;
        amountCents: number;
        currency?: string;
      };
    }
  | {
      kind: 'subscription_changed';
      subscriptionId: string;
      status: string;
      organizationId?: string;
      /**
       * A term the subscription has just been charged for. HandyPay reports a renewal only as the
       * subscription's update (a new period and a new `latest_invoice` on an `active` subscription):
       * no `invoice.paid` was ever observed, so this is the notice of that payment.
       */
      renewal?: { invoiceRef: string; amountCents: number; currency?: string; paidAt: Date };
    }
  | {
      kind: 'refunded';
      refs: string[];
      amountRefundedCents?: number;
      amountCents?: number;
    }
  | { kind: 'dispute'; stage: 'opened' | 'closed'; refs: string[]; outcome?: string }
  | { kind: 'ignored' }
  | { kind: 'unreadable'; reason: string };

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
/** An id given as a string, or as an expanded object with an `id`. */
const idOf = (value: unknown): string | undefined =>
  str(value) ?? (isObj(value) ? str(value.id) : undefined);

function objectOf(event: EventEnvelope): Obj {
  if (!isObj(event.data)) return {};
  return isObj(event.data.object) ? event.data.object : event.data;
}

const metadataOf = (object: Obj): Record<string, string> =>
  isObj(object.metadata)
    ? Object.fromEntries(
        Object.entries(object.metadata).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : {};

/**
 * The tag every checkout BillingSoft creates carries in its metadata. The HandyPay account is
 * shared with other products (Pilloto), and its webhook endpoints deliver everything the account
 * does: BillingSoft acts only on what it can show is its own, which is this tag or something its
 * own database already knows. Anything else is somebody else's and is ignored.
 */
export const EVENT_SOURCE = 'billingsoft';
export const SOURCE_METADATA = { source: EVENT_SOURCE } as const;

/**
 * The fee a pay link added to the charge's balance for the card, which travels with the payment
 * (`cardFeeNetCents` for the e-CF's line, `cardFeeGrossCents` with its ITBIS); none when the link
 * carried none.
 */
function cardFeeOf(metadata: Record<string, string>): { netCents: number; grossCents: number } | undefined {
  const netCents = Number(metadata.cardFeeNetCents);
  const grossCents = Number(metadata.cardFeeGrossCents);
  return Number.isInteger(netCents) && Number.isInteger(grossCents) && netCents > 0 && grossCents > 0
    ? { netCents, grossCents }
    : undefined;
}

/** The `source` the event's object (or the subscription behind an invoice) was tagged with. */
export function sourceOf(event: EventEnvelope): string | undefined {
  const object = objectOf(event);
  const own = metadataOf(object).source;
  if (own) return own;
  const details = object.subscription_details;
  return isObj(details) ? metadataOf(details).source : undefined;
}

/** Where the subscription's own metadata (the Organization it was created for) may be found. */
function organizationOf(object: Obj): string | undefined {
  const own = metadataOf(object).organizationId;
  if (own) return own;
  const details = object.subscription_details;
  if (isObj(details)) return metadataOf(details).organizationId;
  return undefined;
}

/**
 * The payment a subscription's update tells of: it is `active` (a failed charge leaves it `past_due`,
 * a trial `trialing`), its latest invoice is named, and the period it is in is charged at the
 * price of its item. Told again by later updates of the same invoice, which are recognised by it.
 */
function renewalOf(
  object: Obj,
  updated: boolean,
  status: string,
): { invoiceRef: string; amountCents: number; currency?: string; paidAt: Date } | undefined {
  if (!updated || status !== 'active') return undefined;
  const invoiceRef = idOf(object.latest_invoice);
  const items = isObj(object.items) && Array.isArray(object.items.data) ? object.items.data : [];
  const item = items.find(isObj);
  const price = item && isObj(item.price) ? item.price : undefined;
  const unit = price ? num(price.unit_amount) : undefined;
  if (!invoiceRef || !item || !unit || unit <= 0) return undefined;
  const start = num(item.current_period_start);
  if (!start) return undefined;
  const quantity = num(item.quantity) ?? 1;
  return {
    invoiceRef,
    amountCents: unit * quantity,
    ...(str(object.currency) && { currency: str(object.currency) }),
    paidAt: new Date(start * 1000),
  };
}

const at = (seconds: number | undefined, fallback: Date): Date =>
  seconds ? new Date(seconds * 1000) : fallback;

/** Reads one verified event into what it means. `received` is when it arrived. */
export function readEvent(event: EventEnvelope, received: Date): Fact {
  const object = objectOf(event);
  const when = at(event.created, received);

  switch (event.type) {
    case 'invoice.paid': {
      const invoiceRef = str(object.id);
      const amountCents = num(object.amount_paid) ?? num(object.amount_due) ?? num(object.total);
      if (!invoiceRef || !amountCents || amountCents <= 0) {
        return { kind: 'unreadable', reason: 'invoice.paid without an invoice id or an amount' };
      }
      return {
        kind: 'payment_received',
        // The payment behind the invoice when HandyPay says it; the invoice itself otherwise.
        paymentRef: idOf(object.payment_intent) ?? invoiceRef,
        invoiceRef,
        ...(idOf(object.subscription) && { subscriptionId: idOf(object.subscription) }),
        ...(idOf(object.customer) && { customerId: idOf(object.customer) }),
        ...(organizationOf(object) && { organizationId: organizationOf(object) }),
        amountCents,
        ...(str(object.currency) && { currency: str(object.currency) }),
        paidAt: when,
      };
    }

    case 'invoice.payment_failed':
      return {
        kind: 'payment_failed',
        ...(idOf(object.subscription) && { subscriptionId: idOf(object.subscription) }),
        ...(organizationOf(object) && { organizationId: organizationOf(object) }),
      };

    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const sessionId = str(object.id);
      if (!sessionId) return { kind: 'unreadable', reason: `${event.type} without a session id` };
      const mode =
        object.mode === 'subscription' || object.subscription ? 'subscription' : 'payment';
      const paid =
        event.type === 'checkout.session.async_payment_succeeded' ||
        object.payment_status === 'paid' ||
        object.payment_status === 'no_payment_required';
      const metadata = metadataOf(object);
      const amountCents = num(object.amount_total);
      return {
        kind: 'checkout_completed',
        sessionId,
        mode,
        paid,
        ...(idOf(object.subscription) && { subscriptionId: idOf(object.subscription) }),
        ...(idOf(object.customer) && { customerId: idOf(object.customer) }),
        ...(metadata.organizationId && { organizationId: metadata.organizationId }),
        ...(mode === 'subscription' &&
          object.payment_status === 'paid' &&
          amountCents &&
          amountCents > 0 &&
          idOf(object.invoice) && {
            invoice: {
              ref: idOf(object.invoice) as string,
              amountCents,
              ...(str(object.currency) && { currency: str(object.currency) }),
              paidAt: when,
            },
          }),
        ...(mode === 'payment' &&
          paid &&
          amountCents && {
            payment: {
              paymentRef: idOf(object.payment_intent) ?? sessionId,
              ...(metadata.chargeId && { chargeId: metadata.chargeId }),
              ...(cardFeeOf(metadata) && { cardFee: cardFeeOf(metadata) }),
              ...(metadata.orderId && { orderId: metadata.orderId }),
              amountCents,
              ...(str(object.currency) && { currency: str(object.currency) }),
            },
          }),
      };
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const subscriptionId = str(object.id);
      if (!subscriptionId) return { kind: 'unreadable', reason: `${event.type} without an id` };
      const status =
        event.type === 'customer.subscription.deleted' ? 'canceled' : (str(object.status) ?? '');
      const renewal = renewalOf(object, event.type === 'customer.subscription.updated', status);
      return {
        kind: 'subscription_changed',
        subscriptionId,
        status,
        ...(organizationOf(object) && { organizationId: organizationOf(object) }),
        ...(renewal && { renewal }),
      };
    }

    case 'charge.refunded': {
      const refs = [
        str(object.id),
        idOf(object.payment_intent),
        idOf(object.invoice),
        str(object.payment_intent_id),
      ].filter((ref): ref is string => !!ref);
      if (refs.length === 0)
        return { kind: 'unreadable', reason: 'charge.refunded without a reference' };
      return {
        kind: 'refunded',
        refs,
        ...(num(object.amount_refunded) !== undefined && {
          amountRefundedCents: num(object.amount_refunded),
        }),
        ...(num(object.amount) !== undefined && { amountCents: num(object.amount) }),
      };
    }

    case 'charge.dispute.created':
    case 'charge.dispute.closed': {
      const refs = [idOf(object.charge), idOf(object.payment_intent), str(object.id)].filter(
        (ref): ref is string => !!ref,
      );
      return {
        kind: 'dispute',
        stage: event.type === 'charge.dispute.created' ? 'opened' : 'closed',
        refs,
        ...(str(object.status) && { outcome: str(object.status) }),
      };
    }

    default:
      return { kind: 'ignored' };
  }
}

/** Every event type BillingSoft subscribes the webhook endpoint to. */
export const WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed',
] as const;
