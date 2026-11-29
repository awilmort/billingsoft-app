import {
  apiConfigTestResponseSchema,
  apiDocumentDetailResponseSchema,
  apiDocumentResponseSchema,
  apiErrorBodySchema,
  apiKeyListResponseSchema,
  apiOnboardingResponseSchema,
  createdApiKeyResponseSchema,
  documentListResponseSchema,
  printedDocumentResponseSchema,
  sequenceListResponseSchema,
  sequenceResponseSchema,
  webhookResponseSchema,
  webhookSecretResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import request from 'supertest';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import type { DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { FAILED_API_KEY_ATTEMPTS_PER_WINDOW } from '../../middleware/rateLimit';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { ApiClient } from '../apiClients/apiClient.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { DOCUMENTS_PAGE_SIZE } from '../documents/documents.routes';
import { Organization } from '../organizations/organization.model';
import { encodeSecurityCode } from '../printing/timbre';
import { EXAMPLES } from './operations';

useTestDatabase();

let context: BillingTestApp;
let app: Express;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let key: string;
const clock = (ms: number) => context.clock.advance(ms);

/** Issues a key through the dashboard, as an integrator's administrator would. */
async function issueKey(as: DashboardUser, name = 'Pilloto') {
  const res = await as.post('/api-keys', { name });
  expect(res.status).toBe(201);
  return createdApiKeyResponseSchema.parse(res.body);
}

const api = (token = key) => ({
  get: (path: string) => request(app).get(`/v1${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}, idempotencyKey?: string) => {
    const req = request(app).post(`/v1${path}`).set('Authorization', `Bearer ${token}`);
    return (idempotencyKey ? req.set('Idempotency-Key', idempotencyKey) : req).send(body);
  },
  put: (path: string, body: object) =>
    request(app).put(`/v1${path}`).set('Authorization', `Bearer ${token}`).send(body),
  delete: (path: string) =>
    request(app).delete(`/v1${path}`).set('Authorization', `Bearer ${token}`),
});

beforeEach(async () => {
  context = billingTestApp();
  ({ app } = context);
  ({ organizationId, admin } = await billingOrganization(context, '131000001'));
  ({ key } = await issueKey(admin));
});

describe('API keys', () => {
  it('shows the key once, stores only its hash, and lists keys by prefix', async () => {
    const { apiKey, key: secret } = await issueKey(admin, 'Second');

    expect(secret).toMatch(/^bs_test_/);
    expect(apiKey.prefix).toBe(secret.slice(0, 12));
    const list = apiKeyListResponseSchema.parse((await admin.get('/api-keys')).body);
    expect(JSON.stringify(list)).not.toContain(secret);
    expect(list.keys.map((k) => k.name)).toEqual(['Second', 'Pilloto']);
    const stored = await ApiClient.findById(apiKey.id).lean();
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it('lets old and new keys work together, records use, and stops a revoked key at once', async () => {
    const second = await issueKey(admin, 'Rotation');
    expect((await api().get('/config/test')).status).toBe(200);
    expect((await api(second.key).get('/config/test')).status).toBe(200);

    expect((await admin.post(`/api-keys/${second.apiKey.id}/revoke`)).status).toBe(200);

    expect((await api(second.key).get('/config/test')).status).toBe(401);
    expect((await api().get('/config/test')).status).toBe(200);
    const keys = apiKeyListResponseSchema.parse((await admin.get('/api-keys')).body).keys;
    expect(keys.find((k) => k.id === second.apiKey.id)!.revokedAt).toBeDefined();
    expect(keys.find((k) => k.name === 'Pilloto')!.lastUsedAt).toBeDefined();
    const events = await runWithTenant(organizationId, () =>
      AuditEvent.find().sort({ _id: 1 }).lean(),
    );
    expect(events.map((e) => e.action)).toEqual([
      'api_key.created',
      'api_key.created',
      'api_key.revoked',
    ]);
  });

  it('is managed only with billing.api.manage, and only within the Organization', async () => {
    const other = (await billingOrganization(context, '131000002')).admin;
    const { apiKey } = await issueKey(admin, 'Mine');

    expect(apiKeyListResponseSchema.parse((await other.get('/api-keys')).body).keys).toEqual([]);
    expect((await other.post(`/api-keys/${apiKey.id}/revoke`)).status).toBe(404);
  });
});

describe('issuing through the API', () => {
  it('creates an invoice from a key alone, then reads its status, XML and PDF', async () => {
    const res = await api().post('/invoices', EXAMPLES.invoices, 'order-1');

    expect(res.status).toBe(201);
    const created = apiDocumentResponseSchema.parse(res.body);
    expect(created).toMatchObject({ type: '31', encf: 'E310000000001', status: 'in_process' });
    expect(created.trackId).toBeTruthy();

    const detail = apiDocumentDetailResponseSchema.parse(
      (await api().get(`/documents/${created.documentId}`)).body,
    ).document;
    expect(detail).toMatchObject({ buyerName: 'Hotel Ejemplo, S.A.', total: '2950.00' });
    const xml = await api().get(`/documents/${created.documentId}/xml`);
    expect(await dgiiXsdErrors('31', xml.text, { signed: true })).toEqual([]);
    const pdf = await api().get(`/documents/${created.documentId}/pdf`).buffer(true);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const stored = await runWithTenant(organizationId, () =>
      EcfDocument.findById(created.documentId).lean(),
    );
    expect(stored!.issuedBy).toMatch(/^apiClient:/);

    const refreshed = await api().post(`/documents/${created.documentId}/refresh-status`);
    expect(apiDocumentDetailResponseSchema.parse(refreshed.body).document.status).toBe('accepted');
  });

  it('issues a credit note and another type through their routes', async () => {
    const { documentId } = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', EXAMPLES.invoices, 'a')).body,
    );
    await api().post(`/documents/${documentId}/refresh-status`);

    const note = await api().post('/credit-notes', EXAMPLES['credit-notes'], 'b');
    const expense = await api().post('/other', EXAMPLES.other, 'c');

    expect(apiDocumentResponseSchema.parse(note.body)).toMatchObject({
      type: '34',
      encf: 'E340000000001',
    });
    expect(apiDocumentResponseSchema.parse(expense.body)).toMatchObject({ type: '43' });
  });

  it('returns the original response for a repeated Idempotency-Key, issuing once', async () => {
    const first = await api().post('/invoices', EXAMPLES.invoices, 'same');
    const again = await api().post('/invoices', EXAMPLES.invoices, 'same');

    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(1);
  });

  it('issues once when the same key arrives twice at the same time', async () => {
    const [a, b] = await Promise.all([
      api().post('/invoices', EXAMPLES.invoices, 'race'),
      api().post('/invoices', EXAMPLES.invoices, 'race'),
    ]);

    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(1);
  });

  it('refuses a key reused for another request, and a missing key, issuing nothing', async () => {
    await api().post('/invoices', EXAMPLES.invoices, 'k');

    const reused = await api().post('/invoices', { ...EXAMPLES.invoices, type: '32' }, 'k');
    const missing = await api().post('/invoices', EXAMPLES.invoices);

    expect(reused.status).toBe(409);
    expect(missing.status).toBe(400);
    expect(apiErrorBodySchema.parse(missing.body).error.fields).toHaveProperty(['Idempotency-Key']);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(1);
  });

  it('names what is wrong, releases the key for the corrected retry, and keeps types to their routes', async () => {
    const bad = { ...EXAMPLES.invoices, buyer: undefined };
    const refused = await api().post('/invoices', bad, 'fix');
    expect(refused.status).toBe(400);
    expect(apiErrorBodySchema.parse(refused.body).error.fields).toHaveProperty('buyer');

    expect((await api().post('/invoices', EXAMPLES.invoices, 'fix')).status).toBe(201);
    const wrongRoute = await api().post('/invoices', { ...EXAMPLES.invoices, type: '34' }, 'x');
    expect(apiErrorBodySchema.parse(wrongRoute.body).error.fields).toHaveProperty('type');
  });

  it('never reaches another Organization’s documents: 404, as if unknown', async () => {
    const { documentId } = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', EXAMPLES.invoices, 'mine')).body,
    );
    const other = await billingOrganization(context, '131000002');
    const otherKey = (await issueKey(other.admin, 'Other')).key;

    for (const path of ['', '/xml', '/pdf']) {
      expect((await api(otherKey).get(`/documents/${documentId}${path}`)).status).toBe(404);
    }
    expect((await api(otherKey).post(`/documents/${documentId}/refresh-status`)).status).toBe(404);
  });

  it('refuses requests without a valid key', async () => {
    expect((await request(app).get('/v1/config/test')).status).toBe(401);
    expect((await api('bs_test_nope').get('/config/test')).status).toBe(401);
  });

  describe('guessing keys', () => {
    const guess = () => api('bs_test_nope').get('/config/test');

    it('stops a source that keeps sending wrong keys, a valid key from it included', async () => {
      for (let i = 0; i < FAILED_API_KEY_ATTEMPTS_PER_WINDOW; i++) {
        expect((await guess()).status).toBe(401);
      }

      const limited = await guess();
      expect(limited.status).toBe(429);
      expect(apiErrorBodySchema.parse(limited.body).error.code).toBe('RATE_LIMITED');
      expect((await api().get('/config/test')).status).toBe(429);
    });

    it('does not count requests that authenticate, however many there are', async () => {
      for (let i = 0; i < FAILED_API_KEY_ATTEMPTS_PER_WINDOW + 5; i++) {
        expect((await api().get('/config/test')).status).toBe(200);
      }

      expect((await guess()).status).toBe(401);
    });

    it('does not count a valid key refused for another reason', async () => {
      await Organization.updateOne({ _id: organizationId }, { isActive: false });
      for (let i = 0; i < FAILED_API_KEY_ATTEMPTS_PER_WINDOW + 1; i++) {
        expect((await api().get('/config/test')).status).toBe(403);
      }
    });
  });
});

describe('account and sequences', () => {
  it('tests the key, annuls unused numbers and refuses used ones, and looks up the directory', async () => {
    const config = apiConfigTestResponseSchema.parse((await api().get('/config/test')).body);
    expect(config).toMatchObject({
      organization: { rnc: '131000001' },
      certificate: 'valid',
      environment: 'testecf',
    });
    expect(config.usableTypes).toHaveLength(10);

    expect((await api().post('/sequences/annul', EXAMPLES.annul)).status).toBe(200);
    await api().post('/invoices', EXAMPLES.invoices, 'used');
    const used = await api().post('/sequences/annul', {
      ranges: [{ documentType: '31', from: 1, to: 1 }],
    });
    expect(used.status).toBe(400);

    expect((await api().get('/directory?rnc=abc')).status).toBe(400);
    expect((await api().get('/directory?rnc=101000002')).status).toBe(404);
  });
});

describe('GET /v1/onboarding', () => {
  it('says what is done, and that the Organization is not certified until DGII says so', async () => {
    const res = await api().get('/onboarding');

    const body = apiOnboardingResponseSchema.parse(res.body);
    expect(body).toMatchObject({ environment: 'testecf', certification: 'not_started' });
    expect(body.onboarding.complete).toBe(false);
    const done = Object.fromEntries(body.onboarding.steps.map((s) => [s.step, s.done]));
    // The ranges of the test environment are not what it needs to issue in production.
    expect(done).toMatchObject({ profile: true, certificate: true, sequences: false });
    expect(done.first_document).toBe(false);
    expect(body.onboarding.inProduction).toBe(false);

    await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });
    expect(apiOnboardingResponseSchema.parse((await api().get('/onboarding')).body)).toMatchObject({
      environment: 'certecf',
      certification: 'in_progress',
    });
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'ecf' });
    expect(apiOnboardingResponseSchema.parse((await api().get('/onboarding')).body)).toMatchObject({
      environment: 'ecf',
      certification: 'certified',
    });
  });
});

describe('a point of sale', () => {
  const ticket = (externalRef: string, key = externalRef) =>
    api().post('/invoices', { ...EXAMPLES.invoices, externalRef }, key);

  it('sends its ticket number and gets back what a receipt prints', async () => {
    const res = await ticket('ticket-0001');

    expect(res.status).toBe(201);
    const created = apiDocumentResponseSchema.parse(res.body);
    expect(created).toMatchObject({
      encf: 'E310000000001',
      externalRef: 'ticket-0001',
      total: '2950.00',
    });
    expect(created.securityCode).toHaveLength(6);
    // The QR points at DGII's timbre check, for this document and no other.
    expect(created.qrUrl).toContain('https://ecf.dgii.gov.do/');
    expect(created.qrUrl).toContain('ENCF=E310000000001');
    expect(created.qrUrl).toContain('MontoTotal=2950.00');
    // The security code is part of a base64 signature: the URL carries its reserved characters as %XX.
    expect(created.qrUrl).toContain(`CodigoSeguridad=${encodeSecurityCode(created.securityCode)}`);
  });

  it('finds a ticket by its number, exactly, and shows it in the document and the list', async () => {
    const created = apiDocumentResponseSchema.parse((await ticket('ticket-0001')).body);
    await ticket('ticket-0002');
    await ticket('ticket-00019');

    const found = documentListResponseSchema.parse(
      (await api().get('/documents?externalRef=ticket-0001')).body,
    );

    expect(found.total).toBe(1);
    expect(found.documents[0]).toMatchObject({
      id: created.documentId,
      externalRef: 'ticket-0001',
    });
    const detail = apiDocumentDetailResponseSchema.parse(
      (await api().get(`/documents/${created.documentId}`)).body,
    ).document;
    expect(detail.externalRef).toBe('ticket-0001');
    const none = documentListResponseSchema.parse(
      (await api().get('/documents?externalRef=ticket-9')).body,
    );
    expect(none.total).toBe(0);
  });

  it('is not undone by a lost answer: asking again with the same key returns the same document', async () => {
    const first = await ticket('ticket-0001', 'uuid-1');
    const again = await ticket('ticket-0001', 'uuid-1');

    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    const found = documentListResponseSchema.parse(
      (await api().get('/documents?externalRef=ticket-0001')).body,
    );
    expect(found.total).toBe(1);
  });

  it('leaves the identifier out when the sale has none, and refuses one that is too long', async () => {
    const plain = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', EXAMPLES.invoices, 'plain')).body,
    );
    const tooLong = await ticket('x'.repeat(101), 'long');

    expect(plain.externalRef).toBeUndefined();
    expect(tooLong.status).toBe(400);
    expect(apiErrorBodySchema.parse(tooLong.body).error.fields).toHaveProperty('externalRef');
  });

  it('gives the receipt as data: issuer, lines, totals, dates and the same QR the answer carried', async () => {
    const created = apiDocumentResponseSchema.parse((await ticket('ticket-0001')).body);

    const res = await api().get(`/documents/${created.documentId}/print`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { print } = printedDocumentResponseSchema.parse(res.body);
    expect(print).toMatchObject({
      encf: 'E310000000001',
      securityCode: created.securityCode,
      timbreUrl: created.qrUrl,
      totals: { total: '2950.00' },
      buyer: { razonSocial: 'Hotel Ejemplo, S.A.', rnc: '101000002' },
    });
    expect(print.issuer.rnc).toBe('131000001');
    expect(print.lines).toHaveLength(1);
    expect(print.lines[0]).toMatchObject({
      name: 'Suscripción mensual BillingSoft',
      amount: '2500.00',
    });
    expect(print.contingencyLegend).toBeUndefined();
  });

  it('answers 404 for another Organization’s document, as if it did not exist', async () => {
    const created = apiDocumentResponseSchema.parse((await ticket('ticket-0001')).body);
    const other = await billingOrganization(context, '131000002');
    const { key: otherKey } = await issueKey(other.admin);

    const res = await api(otherKey).get(`/documents/${created.documentId}/print`);

    expect(res.status).toBe(404);
  });
});

describe('GET /v1/documents', () => {
  const list = async (query = '', token = key) => {
    const res = await api(token).get(`/documents${query}`);
    expect(res.status).toBe(200);
    return documentListResponseSchema.parse(res.body);
  };

  it('lists the Organization’s documents newest first, with filters and pages', async () => {
    await api().post('/invoices', EXAMPLES.invoices, 'a');
    clock(1000);
    await api().post('/invoices', { ...EXAMPLES.invoices, type: '32' }, 'b');
    clock(1000);
    await api().post('/invoices', EXAMPLES.invoices, 'c');

    const all = await list();
    expect(all).toMatchObject({ total: 3, page: 1, pageSize: DOCUMENTS_PAGE_SIZE });
    expect(all.documents.map((d) => d.encf)).toEqual([
      'E310000000002',
      'E320000000001',
      'E310000000001',
    ]);
    expect((await list('?type=32')).documents.map((d) => d.encf)).toEqual(['E320000000001']);
    // A consumer invoice's summary is answered at once; the others wait for DGII.
    expect((await list('?status=accepted')).documents.map((d) => d.encf)).toEqual([
      'E320000000001',
    ]);
    expect((await list('?status=in_process')).total).toBe(2);
    expect((await list('?q=0000002')).documents.map((d) => d.encf)).toEqual(['E310000000002']);
    expect((await list('?from=2026-10-23')).total).toBe(0);
    expect((await list('?from=2026-10-22&to=2026-10-22')).total).toBe(3);
    expect((await list('?page=2')).documents).toEqual([]);
  });

  it('refuses an invalid filter, and shows only the key’s Organization', async () => {
    await api().post('/invoices', EXAMPLES.invoices, 'mine');
    const other = await billingOrganization(context, '131000002');
    const otherKey = (await issueKey(other.admin, 'Other')).key;

    expect((await api().get('/documents?type=99')).status).toBe(400);
    expect((await api().get('/documents?from=2026-10-23&to=2026-10-01')).status).toBe(400);
    expect((await list('', otherKey)).total).toBe(0);
  });
});

describe('/v1/sequences', () => {
  it('lists the authorized ranges and records another', async () => {
    const before = sequenceListResponseSchema.parse((await api().get('/sequences')).body);
    expect(before.sequences).toHaveLength(10);
    expect(before.sequences[0]).toMatchObject({ rangeStart: 1, rangeEnd: 100, usable: true });

    const recorded = await api().post('/sequences', {
      ...EXAMPLES.sequence,
      rangeStart: 101,
      rangeEnd: 200,
    });

    expect(recorded.status).toBe(201);
    expect(sequenceResponseSchema.parse(recorded.body).sequence).toMatchObject({
      documentType: '31',
      rangeStart: 101,
      rangeEnd: 200,
      remaining: 100,
    });
    const after = sequenceListResponseSchema.parse((await api().get('/sequences')).body);
    expect(after.sequences).toHaveLength(11);
  });

  it('refuses an overlapping range and an expiry that does not suit the type', async () => {
    const overlap = await api().post('/sequences', { ...EXAMPLES.sequence, rangeStart: 50 });
    const noExpiry = await api().post('/sequences', {
      documentType: '31',
      rangeStart: 101,
      rangeEnd: 200,
    });
    const needlessExpiry = await api().post('/sequences', {
      documentType: '32',
      rangeStart: 101,
      rangeEnd: 200,
      expiresOn: '2027-12-31',
    });

    expect(overlap.status).toBe(409);
    expect(noExpiry.status).toBe(400);
    expect(apiErrorBodySchema.parse(noExpiry.body).error.fields).toHaveProperty('expiresOn');
    expect(needlessExpiry.status).toBe(400);
  });
});

describe('/v1/webhook', () => {
  it('registers itself: the secret once, then the URL alone, rotation and removal', async () => {
    expect(webhookResponseSchema.parse((await api().get('/webhook')).body).webhook).toBeNull();

    const first = webhookSecretResponseSchema.parse(
      (await api().put('/webhook', { url: 'https://8.8.8.8/hooks/billingsoft' })).body,
    );
    expect(first.secret).toMatch(/^whsec_/);
    const again = webhookSecretResponseSchema.parse(
      (await api().put('/webhook', { url: 'https://8.8.4.4/other' })).body,
    );
    expect(again).toMatchObject({ webhook: { url: 'https://8.8.4.4/other' } });
    expect(again.secret).toBeUndefined();

    const rotated = webhookSecretResponseSchema.parse(
      (await api().post('/webhook/rotate-secret')).body,
    );
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(first.secret);

    expect((await api().delete('/webhook')).status).toBe(204);
    expect(webhookResponseSchema.parse((await api().get('/webhook')).body).webhook).toBeNull();
    const events = await runWithTenant(organizationId, () =>
      AuditEvent.find({ action: /^webhook/ })
        .sort({ _id: 1 })
        .lean(),
    );
    expect(events.map((e) => [e.action, e.actor.startsWith('apiClient:')])).toEqual([
      ['webhook.set', true],
      ['webhook.set', true],
      ['webhook.secret_rotated', true],
    ]);
  });

  it('refuses a URL that is not https or not public, and rotating without a webhook', async () => {
    expect((await api().put('/webhook', { url: 'http://example.com/hook' })).status).toBe(400);
    expect((await api().put('/webhook', { url: 'https://127.0.0.1/hook' })).status).toBe(400);
    expect((await api().post('/webhook/rotate-secret')).status).toBe(404);
  });
});
