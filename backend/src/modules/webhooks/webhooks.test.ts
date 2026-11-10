import { createHmac } from 'node:crypto';
import {
  apiDocumentResponseSchema,
  webhookResponseSchema,
  webhookSecretResponseSchema,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from '@billingsoft/shared';
import { pino } from 'pino';
import request from 'supertest';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { TEST_TOTP_KEY, type TestClock } from '../../../test/app';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import type { DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createSecretBox } from '../../lib/secretBox';
import { runWithTenant } from '../../tenancy/tenantContext';
import { EXAMPLES } from '../api/operations';
import { isPrivateAddress, urlProblem } from './ssrf';
import { WebhookDeliveryRecord } from './webhook.model';
import {
  createWebhooks,
  MAX_DELIVERY_ATTEMPTS,
  retryDelay,
  signWebhook,
  type WebhookSender,
} from './webhooks.service';

useTestDatabase();

const URL_OK = 'https://8.8.8.8/hooks/billingsoft';
const logger = pino({ level: 'silent' });

let context: BillingTestApp;
let app: Express;
let clock: TestClock;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let sent: { url: string; headers: Record<string, string>; body: string }[];
let answer: number | Error;
let deliverDue: () => Promise<number>;

beforeEach(async () => {
  context = billingTestApp();
  ({ app, clock } = context);
  ({ organizationId, admin } = await billingOrganization(context, '131000001'));
  sent = [];
  answer = 200;
  const send: WebhookSender = (message) => {
    sent.push(message);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const service = createWebhooks({
    secrets: createSecretBox(TEST_TOTP_KEY),
    send,
    logger,
    now: clock.now,
  });
  deliverDue = () => service.deliverDue();
});

const register = async (url = URL_OK) =>
  webhookSecretResponseSchema.parse((await admin.put('/webhook', { url })).body);
const deliveries = () =>
  runWithTenant(organizationId, () => WebhookDeliveryRecord.find().sort({ createdAt: 1 }).lean());

/** Issues a document with an API key and has DGII's verdict come in (refresh-status). */
async function acceptedDocument() {
  const key = (await admin.post('/api-keys', { name: 'k' })).body as { key: string };
  const created = await request(app)
    .post('/v1/invoices')
    .set('Authorization', `Bearer ${key.key}`)
    .set('Idempotency-Key', 'one')
    .send(EXAMPLES.invoices);
  const { documentId } = apiDocumentResponseSchema.parse(created.body);
  await request(app)
    .post(`/v1/documents/${documentId}/refresh-status`)
    .set('Authorization', `Bearer ${key.key}`);
  return documentId;
}

describe('registering the webhook', () => {
  it('shows the secret once, on creation, and keeps the URL after', async () => {
    const created = await register();
    expect(created.secret).toMatch(/^whsec_/);

    const moved = await register('https://8.8.4.4/other');
    const state = webhookResponseSchema.parse((await admin.get('/webhook')).body);

    expect(moved.secret).toBeUndefined();
    expect(state.webhook?.url).toBe('https://8.8.4.4/other');
    expect(JSON.stringify(state)).not.toContain(created.secret!);
    const rotated = webhookSecretResponseSchema.parse(
      (await admin.post('/webhook/rotate-secret')).body,
    );
    expect(rotated.secret).not.toBe(created.secret);
  });

  it.each([
    'http://8.8.8.8/hook',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://10.1.2.3/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/hook',
    'https://[::ffff:192.168.0.1]/hook',
    'https://user:pass@8.8.8.8/hook',
  ])('refuses %s', async (url) => {
    const res = await admin.put('/webhook', { url });

    expect(res.status).toBe(400);
    expect((await admin.get('/webhook')).body).toMatchObject({ webhook: null });
  });

  it('judges addresses: private, loopback, link-local and mapped ones are refused; public ones are not', () => {
    for (const address of [
      '10.0.0.1',
      '127.0.0.1',
      '169.254.1.1',
      '172.20.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
    expect(urlProblem('https://example.com/hook')).toBeNull();
  });

  it('is managed only with billing.api.manage, and only within the Organization', async () => {
    await register();
    const other = (await billingOrganization(context, '131000002')).admin;

    expect((await other.get('/webhook')).body).toMatchObject({ webhook: null });
  });
});

describe('delivering events', () => {
  it('sends a verifiably signed document.accepted once DGII resolves the document', async () => {
    const { secret } = await register();

    const documentId = await acceptedDocument();
    expect(await deliverDue()).toBe(1);

    const [message] = sent;
    expect(message!.url).toBe(URL_OK);
    const event = JSON.parse(message!.body) as {
      id: string;
      type: string;
      organizationId: string;
      data: { documentId: string };
    };
    expect(event).toMatchObject({
      type: 'document.accepted',
      // A partner receiving its customers' events tells them apart by this.
      organizationId: String(organizationId),
      data: { documentId, encf: 'E310000000001' },
    });
    expect(message!.headers[WEBHOOK_EVENT_ID_HEADER]).toBe(event.id);
    const [, timestamp, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      message!.headers[WEBHOOK_SIGNATURE_HEADER]!,
    )!;
    expect(mac).toBe(
      createHmac('sha256', secret!).update(`${timestamp}.${message!.body}`).digest('hex'),
    );
    expect((await deliveries()).map((d) => d.status)).toEqual(['delivered']);
  });

  it('queues nothing without a webhook', async () => {
    await acceptedDocument();

    expect(await deliverDue()).toBe(0);
    expect(await deliveries()).toEqual([]);
  });

  it('retries a failing consumer with backoff and the same event, then records the failure', async () => {
    await register();
    await acceptedDocument();
    answer = 500;

    await deliverDue();
    let [delivery] = await deliveries();
    expect(delivery).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 500 });
    expect(delivery!.nextAttemptAt!.getTime() - clock.now().getTime()).toBe(retryDelay(1));
    expect(await deliverDue()).toBe(0); // not due yet

    for (let attempt = 2; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
      clock.advance(retryDelay(attempt - 1) + 1);
      await deliverDue();
    }

    [delivery] = await deliveries();
    expect(delivery).toMatchObject({ status: 'failed', attempts: MAX_DELIVERY_ATTEMPTS });
    expect(new Set(sent.map((m) => m.headers[WEBHOOK_EVENT_ID_HEADER])).size).toBe(1);
    expect(sent).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    const state = webhookResponseSchema.parse((await admin.get('/webhook')).body);
    expect(state.deliveries[0]).toMatchObject({ status: 'failed' });
  });

  it('delivers after a network failure once the consumer is back', async () => {
    await register();
    await acceptedDocument();
    answer = new Error('connect ECONNREFUSED');
    await deliverDue();

    answer = 204;
    clock.advance(retryDelay(1) + 1);
    await deliverDue();

    expect((await deliveries())[0]).toMatchObject({ status: 'delivered', attempts: 2 });
  });

  it('signs differently for a different secret or body', () => {
    const at = new Date('2026-10-22T14:00:00Z');
    expect(signWebhook('a', '{}', at)).not.toBe(signWebhook('b', '{}', at));
    expect(signWebhook('a', '{}', at)).not.toBe(signWebhook('a', '{"x":1}', at));
  });
});
