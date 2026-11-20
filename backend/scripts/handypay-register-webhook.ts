// Registers BillingSoft's webhook endpoint with HandyPay (docs/HANDYPAY_INTEGRATION_PLAN.md, M5).
//
//   npm run handypay:register-webhook -- --url https://api.billingsoft.net/integrations/handypay/webhook
//
// Needs HANDYPAY_API_KEY in backend/.env or the environment (a hp_test_ key registers a sandbox
// endpoint, a hp_live_ key a live one). HandyPay shows the endpoint's signing secret ONCE, here: copy
// it straight into HANDYPAY_WEBHOOK_SECRET (Render, and backend/.env locally) and nowhere else. Run it
// yourself in your own terminal; the secret must not be pasted into chat, tickets or commits.
//
// It refuses to register a URL that already has an active endpoint, since two would deliver every
// event twice. To replace one, rotate its secret in the Merchant Portal instead.
import { parseArgs } from 'node:util';
import {
  createHandyPayClient,
  HANDYPAY_BASE_URL,
  keyMode,
} from '../src/modules/collections/handypay.client';
import { WEBHOOK_EVENTS } from '../src/modules/collections/events';

const { values } = parseArgs({ options: { url: { type: 'string' } } });
const apiKey = process.env.HANDYPAY_API_KEY;
if (!apiKey) throw new Error('Set HANDYPAY_API_KEY first.');
if (!values.url?.startsWith('https://')) {
  throw new Error('Pass --url with the HTTPS address of the API’s /integrations/handypay/webhook.');
}

const existing = await createHandyPayClient({ apiKey }).listWebhookEndpoints();
if (existing.some((endpoint) => endpoint.url === values.url && endpoint.isActive)) {
  throw new Error(
    'That URL already has an active endpoint. Rotate its secret in the Merchant Portal instead.',
  );
}

const response = await fetch(`${HANDYPAY_BASE_URL}/webhook-endpoints`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ url: values.url, events: WEBHOOK_EVENTS }),
});
const body = (await response.json()) as {
  success?: boolean;
  data?: { id?: string; secret?: string };
  error?: { message?: string };
};
if (!response.ok || !body.data?.secret) {
  throw new Error(`HandyPay refused: ${body.error?.message ?? response.status}`);
}

console.log(`Registered a ${keyMode(apiKey)} endpoint (${body.data.id}) for ${values.url}\n`);
console.log('Signing secret (shown once; put it in HANDYPAY_WEBHOOK_SECRET now):\n');
console.log(`  ${body.data.secret}\n`);
