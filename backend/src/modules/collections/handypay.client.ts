import { z } from 'zod';
import {
  ProviderError,
  type CheckoutSession,
  type CollectionProvider,
  type PaymentCheckoutInput,
  type ProviderAccount,
  type ProviderRefund,
  type ProviderSubscription,
  type ProviderWebhookEndpoint,
  type SubscriptionCheckoutInput,
} from './provider';

export const HANDYPAY_BASE_URL = 'https://api.handypay.me/api/v1';

/** `test` for a sandbox key (`hp_test_…`), `live` for a production one (`hp_live_…`). */
export const keyMode = (apiKey: string): 'test' | 'live' =>
  apiKey.startsWith('hp_live_') ? 'live' : 'test';

export interface HandyPayClientOptions {
  apiKey: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Waits between retries of a read; tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const MAX_READ_ATTEMPTS = 3;
const MAX_RETRY_WAIT_MS = 5_000;

// HandyPay's reference does not document every object's shape, so what is read is only what is
// used, and anything else is allowed: a field it adds later breaks nothing.
const envelopeSchema = z.object({
  success: z.boolean().optional(),
  data: z.unknown().optional(),
  request_id: z.string().optional(),
  error: z.object({ code: z.string().optional(), message: z.string().optional() }).optional(),
});

const sessionSchema = z.object({ id: z.string(), url: z.string() });

const subscriptionSchema = z.object({
  id: z.string(),
  status: z.string(),
  customer: z.string().nullish(),
  current_period_start: z.number().nullish(),
  current_period_end: z.number().nullish(),
  cancel_at_period_end: z.boolean().nullish(),
  amount: z.number().nullish(),
  interval: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});

const accountSchema = z.object({
  chargesEnabled: z.boolean().optional(),
  payoutsEnabled: z.boolean().optional(),
});

const endpointSchema = z.object({
  id: z.string(),
  url: z.string(),
  isActive: z.boolean().optional(),
  consecutiveFailures: z.number().optional(),
  mode: z.string().optional(),
});

const stringMap = (value: Record<string, unknown> | null | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );

/**
 * HandyPay's REST API (https://api.handypay.me/api/v1, Bearer key). Reads are retried when HandyPay
 * is rate limiting or failing; writes never are, since a retried create could create twice and the
 * API documents no idempotency key. The key is only ever sent to HandyPay: it appears in no error,
 * log line or response.
 */
export function createHandyPayClient({
  apiKey,
  fetch: fetchImpl = fetch,
  baseUrl = HANDYPAY_BASE_URL,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 15_000,
}: HandyPayClientOptions): CollectionProvider {
  async function call<T extends z.ZodType>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const attempts = method === 'GET' ? MAX_READ_ATTEMPTS : 1;
    let failure: ProviderError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const parsed = envelopeSchema.safeParse(await response.json().catch(() => ({})));
        const envelope = parsed.success ? parsed.data : {};
        if (!response.ok || envelope.success === false) {
          failure = new ProviderError(
            envelope.error?.message ?? `HandyPay answered ${response.status}`,
            response.status,
            envelope.error?.code,
            envelope.request_id,
          );
          if (failure.transient && attempt < attempts) {
            const wait = Number(response.headers.get('Retry-After')) * 1000;
            await sleep(Math.min(MAX_RETRY_WAIT_MS, wait > 0 ? wait : 250 * attempt));
            continue;
          }
          throw failure;
        }
        const data = schema.safeParse(envelope.data);
        if (!data.success) {
          throw new ProviderError(
            'HandyPay answered something unexpected',
            502,
            'unexpected_response',
            envelope.request_id,
          );
        }
        return data.data;
      } catch (err) {
        if (err instanceof ProviderError) {
          if (err.transient && attempt < attempts) continue;
          throw err;
        }
        // Network failure or timeout: nothing says whether a write arrived, so it is not retried.
        failure = new ProviderError('HandyPay could not be reached', 0, 'unreachable');
        if (attempt < attempts) {
          await sleep(250 * attempt);
          continue;
        }
        throw failure;
      }
    }
    throw failure ?? new ProviderError('HandyPay could not be reached', 0, 'unreachable');
  }

  const session = (data: z.infer<typeof sessionSchema>): CheckoutSession => ({
    id: data.id,
    url: data.url,
  });

  return {
    async createSubscriptionCheckout(input: SubscriptionCheckoutInput) {
      return session(
        await call('POST', '/subscription-sessions', sessionSchema, {
          amount_cents: input.amountCents,
          currency: input.currency,
          interval: input.interval,
          interval_count: 1,
          name: input.name,
          quantity: 1,
          ...(input.customerEmail && { customer_email: input.customerEmail }),
          ...(input.trialPeriodDays && { trial_period_days: input.trialPeriodDays }),
          ...(input.setupItems?.length && {
            setup_items: input.setupItems.map((item) => ({
              name: item.name,
              amount_cents: item.amountCents,
              quantity: item.quantity,
            })),
          }),
          metadata: input.metadata,
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
        }),
      );
    },

    async createPaymentCheckout(input: PaymentCheckoutInput) {
      return session(
        await call('POST', '/payment-sessions', sessionSchema, {
          line_items: [
            { amount: input.amountCents, currency: input.currency, name: input.name, quantity: 1 },
          ],
          ...(input.customerEmail && { customer_email: input.customerEmail }),
          metadata: input.metadata,
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
        }),
      );
    },

    async getSubscription(id: string): Promise<ProviderSubscription> {
      const data = await call(
        'GET',
        `/subscriptions/${encodeURIComponent(id)}`,
        subscriptionSchema,
      );
      return {
        id: data.id,
        status: data.status,
        ...(data.customer && { customerId: data.customer }),
        ...(data.current_period_start && {
          currentPeriodStart: new Date(data.current_period_start * 1000),
        }),
        ...(data.current_period_end && {
          currentPeriodEnd: new Date(data.current_period_end * 1000),
        }),
        cancelAtPeriodEnd: data.cancel_at_period_end ?? false,
        ...(data.amount !== null && data.amount !== undefined && { amountCents: data.amount }),
        ...(data.interval && { interval: data.interval }),
        metadata: stringMap(data.metadata),
      };
    },

    async cancelSubscription(id: string) {
      await call('POST', `/subscriptions/${encodeURIComponent(id)}/cancel`, z.unknown());
    },

    async createPortalSession(subscriptionId: string, returnUrl?: string) {
      const data = await call(
        'POST',
        `/subscriptions/${encodeURIComponent(subscriptionId)}/portal-session`,
        z.object({ url: z.string() }),
        returnUrl ? { return_url: returnUrl } : {},
      );
      return { url: data.url };
    },

    async refund(input: ProviderRefund) {
      await call('POST', '/refunds', z.unknown(), {
        ...(input.paymentRef.startsWith('cs_')
          ? { session_id: input.paymentRef }
          : { payment_intent: input.paymentRef }),
        ...(input.amountCents && { amount: input.amountCents }),
        ...(input.reason && { reason: input.reason }),
      });
    },

    async getAccount(): Promise<ProviderAccount> {
      const data = await call('GET', '/account', accountSchema);
      return {
        chargesEnabled: data.chargesEnabled ?? false,
        payoutsEnabled: data.payoutsEnabled ?? false,
      };
    },

    async listWebhookEndpoints(): Promise<ProviderWebhookEndpoint[]> {
      const data = await call('GET', '/webhook-endpoints', z.array(endpointSchema));
      return data.map((endpoint) => ({
        id: endpoint.id,
        url: endpoint.url,
        isActive: endpoint.isActive ?? true,
        consecutiveFailures: endpoint.consecutiveFailures ?? 0,
        ...(endpoint.mode && { mode: endpoint.mode }),
      }));
    },
  };
}
