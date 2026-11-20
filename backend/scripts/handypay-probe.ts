// Phase 0 of docs/HANDYPAY_INTEGRATION_PLAN.md: asks HandyPay's SANDBOX the questions its docs leave
// open, and prints what it answered, so the design rests on facts.
//
//   npm run handypay:probe
//
// Needs HANDYPAY_API_KEY (a hp_test_ key) in backend/.env or the environment. It refuses a live key,
// and never prints the key. It creates two checkout sessions and prints their URLs: open each and
// pay with a sandbox card (https://handypay.me/docs/payment-method-test). Then `npm run
// handypay:events` shows the shape of the webhooks HandyPay sent.
//
// Experiments (each prints HandyPay's own answer or error, which is the point). They mirror the
// prepaid model (plan §0), including the metadata BillingSoft sends:
//   A. A subscription in pesos, charged when the card is entered (a new subscription, a plan change):
//      is DOP accepted, and what do invoice.paid and checkout.session.completed carry (payment
//      reference, amount, the subscription's metadata)?
//   B. The same with a 30-day trial (confirming a price change: the card is saved, the first charge
//      is the day the paid term ends): does trial_period_days work with a card-collecting checkout?
//   C. A DAILY subscription: the sandbox has no time travel, so this rehearses a renewal tomorrow.
//   D. A payment link for an exact amount in pesos (a pack of transactions).
import { createHandyPayClient, keyMode } from '../src/modules/collections/handypay.client';
import { ProviderError } from '../src/modules/collections/provider';

const apiKey = process.env.HANDYPAY_API_KEY;
if (!apiKey) throw new Error('Set HANDYPAY_API_KEY (a hp_test_ key) first.');
if (keyMode(apiKey) !== 'test')
  throw new Error('The probe only runs against the sandbox: use a hp_test_ key.');

const client = createHandyPayClient({ apiKey });
const origin = process.env.APP_ORIGIN ?? 'http://app.localhost:3000';

async function step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    const result = await run();
    console.log(`✔ ${name}`, result);
    return result;
  } catch (err) {
    if (err instanceof ProviderError) {
      console.log(
        `✘ ${name}: HTTP ${err.status} ${err.code ?? ''} ${err.message} (request ${err.requestId ?? '?'})`,
      );
    } else {
      console.log(`✘ ${name}:`, err instanceof Error ? err.message : err);
    }
    return undefined;
  }
}

console.log('Mode: test\n');
await step('Account', () => client.getAccount());
await step('Webhook endpoints', async () =>
  (await client.listWebhookEndpoints()).map((endpoint) => ({
    url: endpoint.url,
    active: endpoint.isActive,
    failures: endpoint.consecutiveFailures,
  })),
);

const subscription = (name: string, extra: Record<string, unknown>) =>
  client.createSubscriptionCheckout({
    amountCents: 105_119,
    currency: 'dop',
    interval: 'month',
    name: `Probe — ${name}`,
    metadata: {
      organizationId: 'probe-organization',
      mandateId: 'probe-mandate',
      kind: 'subscription',
    },
    successUrl: `${origin}/suscripcion?tarjeta=ok`,
    cancelUrl: `${origin}/suscripcion?tarjeta=cancelado`,
    ...extra,
  });

await step('A. Subscription in DOP: RD$1,051.19 monthly, charged now', () =>
  subscription('cobro inmediato', {}),
);
await step('B. The same with a 30-day trial (the first charge is the day the paid term ends)', () =>
  subscription('empieza en 30 días', { trialPeriodDays: 30 }),
);
await step('C1. A daily subscription, paid with 4242…: its renewal tomorrow should succeed', () =>
  subscription('diaria OK', { interval: 'day', amountCents: 5_000 }),
);
await step(
  'C2. Pay with 4000 0000 0000 0341: a 1-day trial saves it without charging; tomorrow’s first charge fails',
  () =>
    subscription('diaria con fallo', {
      interval: 'day',
      amountCents: 5_000,
      trialPeriodDays: 1,
    }),
);
await step('D. Payment link in DOP: RD$328.51 (a pack of transactions)', () =>
  client.createPaymentCheckout({
    amountCents: 32_851,
    currency: 'dop',
    name: 'Probe — transacciones adicionales',
    metadata: { organizationId: 'probe-organization', orderId: 'probe-order', kind: 'pack' },
    successUrl: `${origin}/suscripcion?transacciones=ok`,
    cancelUrl: `${origin}/suscripcion?transacciones=cancelado`,
  }),
);

console.log(
  '\nNext: open the URLs above, pay with a sandbox card (on A use 4000 0000 0000 0002, a decline, first; then 4242… to finish), then run `npm run handypay:events`. Tomorrow run it again to see the daily subscription renew.',
);
