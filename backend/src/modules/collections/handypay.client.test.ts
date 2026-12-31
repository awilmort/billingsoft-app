import { describe, expect, it, vi } from 'vitest';
import { createHandyPayClient, keyMode } from './handypay.client';
import { ProviderError } from './provider';

const KEY = 'hp_test_super_secret_key_value';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const ok = (data: unknown) => json({ success: true, data, request_id: 'req_1' });

const clientWith = (fetchImpl: typeof fetch) =>
  createHandyPayClient({ apiKey: KEY, fetch: fetchImpl, sleep: () => Promise.resolve() });

describe('the HandyPay client', () => {
  it('tells a sandbox key from a live one', () => {
    expect(keyMode('hp_test_x')).toBe('test');
    expect(keyMode('hp_live_x')).toBe('live');
  });

  it('creates a subscription checkout with the amount computed now, as inline pricing', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(ok({ id: 'cs_1', url: 'https://pay/cs_1' })));
    const session = await clientWith(fetchImpl).createSubscriptionCheckout({
      amountCents: 94_400,
      currency: 'dop',
      interval: 'month',
      name: 'Suscripción',
      trialPeriodDays: 14,
      metadata: { organizationId: 'org_1' },
      successUrl: 'https://app/ok',
      cancelUrl: 'https://app/no',
    });

    expect(session).toEqual({ id: 'cs_1', url: 'https://pay/cs_1' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.handypay.me/api/v1/subscription-sessions');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body as string)).toMatchObject({
      amount_cents: 94_400,
      currency: 'dop',
      interval: 'month',
      trial_period_days: 14,
      metadata: { organizationId: 'org_1' },
    });
  });

  it('retries a read that was rate limited, honoring what HandyPay answered', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json(
          { success: false, error: { code: 'rate_limit_exceeded', message: 'slow down' } },
          429,
          {
            'Retry-After': '1',
          },
        ),
      )
      .mockResolvedValueOnce(ok({ chargesEnabled: true, payoutsEnabled: false }));

    const account = await clientWith(fetchImpl as never).getAccount();

    expect(account).toEqual({ chargesEnabled: true, payoutsEnabled: false });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never retries a write: a second create could create twice', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        json({ success: false, error: { code: 'internal_error', message: 'boom' } }, 500),
      ),
    );

    await expect(
      clientWith(fetchImpl as never).createPaymentCheckout({
        amountCents: 100,
        currency: 'dop',
        name: 'x',
        metadata: {},
        successUrl: 'https://a/ok',
        cancelUrl: 'https://a/no',
      }),
    ).rejects.toMatchObject({ status: 500, code: 'internal_error' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports HandyPay’s code and request id, and never the key', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        json(
          {
            success: false,
            error: { code: 'subscription_not_found', message: 'No such' },
            request_id: 'req_9',
          },
          404,
        ),
      ),
    );

    const failure = await clientWith(fetchImpl as never)
      .getSubscription('sub_x')
      .catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({
      status: 404,
      code: 'subscription_not_found',
      requestId: 'req_9',
    });
    expect(JSON.stringify(failure)).not.toContain(KEY);
    expect((failure as Error).message).not.toContain(KEY);
  });

  it('treats an unreachable HandyPay as transient, and an odd answer as an error', async () => {
    const down = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    await expect(clientWith(down as never).getAccount()).rejects.toMatchObject({
      status: 0,
      transient: true,
    });

    const odd = vi.fn(() => Promise.resolve(ok('not a subscription')));
    await expect(clientWith(odd as never).getSubscription('sub_1')).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });

  it('reads a subscription, keeping only what is used', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        ok({
          id: 'sub_1',
          status: 'trialing',
          customer: 'cus_1',
          current_period_start: 1_787_400_000,
          current_period_end: 1_790_000_000,
          cancel_at_period_end: false,
          amount: 94_400,
          interval: 'month',
          metadata: { organizationId: 'org_1', n: 5 },
          a_field_added_later: true,
        }),
      ),
    );

    expect(await clientWith(fetchImpl as never).getSubscription('sub_1')).toMatchObject({
      id: 'sub_1',
      status: 'trialing',
      customerId: 'cus_1',
      currentPeriodStart: new Date(1_787_400_000_000),
      currentPeriodEnd: new Date(1_790_000_000_000),
      amountCents: 94_400,
      metadata: { organizationId: 'org_1' },
    });
  });
});
