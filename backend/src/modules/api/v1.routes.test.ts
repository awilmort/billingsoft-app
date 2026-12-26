import {
  apiConfigTestResponseSchema,
  apiDocumentDetailResponseSchema,
  apiDocumentResponseSchema,
  apiErrorBodySchema,
  apiKeyListResponseSchema,
  apiOnboardingResponseSchema,
  createdApiKeyResponseSchema,
  documentListResponseSchema,
  documentPreviewResponseSchema,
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

describe('POST /v1/documents/preview', () => {
  it('shows a restaurant bill before it is issued, and issues nothing', async () => {
    const res = await api().post('/documents/preview', EXAMPLES.restaurant);

    expect(res.status).toBe(200);
    const { preview } = documentPreviewResponseSchema.parse(res.body);
    // 2,100.00 with ITBIS is 1,779.66 net; less 10% is 1,601.69; ITBIS 288.30; the tip is 10% of
    // the same 1,601.69, and is not taxed.
    expect(preview.totals).toEqual({
      taxed: '1601.69',
      itbis: '288.30',
      legalTip: '160.17',
      total: '2050.16',
    });
    expect(preview.adjustments).toEqual([
      { kind: 'discount', description: 'Cortesía de la casa', tax: 'itbis18', amount: '177.97' },
    ]);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(0);
  });

  it('needs no Idempotency-Key, since it changes nothing, but does need a valid key', async () => {
    expect((await api().post('/documents/preview', EXAMPLES.restaurant)).status).toBe(200);
    expect(
      (await api('bs_live_wrong').post('/documents/preview', EXAMPLES.restaurant)).status,
    ).toBe(401);
  });

  it('refuses what issuing refuses, naming the field', async () => {
    const res = await api().post('/documents/preview', { ...EXAMPLES.restaurant, type: '43' });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['legalTip']);
  });

  it('is the same body a point of sale then issues: the answer carries the totals it previewed', async () => {
    const body = { ...EXAMPLES.restaurant, externalRef: 'mesa-12' };
    const { preview } = documentPreviewResponseSchema.parse(
      (await api().post('/documents/preview', body)).body,
    );

    const created = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', body, 'mesa-12')).body,
    );

    expect(created.totals).toEqual(preview.totals);
    expect(created.total).toBe(preview.totals.total);
    const [kept] = await runWithTenant(organizationId, () => EcfDocument.find().lean());
    expect(await dgiiXsdErrors('32', kept!.xml, { signed: true })).toEqual([]);
  });
});

/** A table of two beers and a steak, one beer 20% off, one fixed 50 off the steak. */
const DISCOUNTED_TICKET = {
  type: '32',
  incomeType: '01',
  payment: { type: 'cash' },
  lines: [
    {
      name: 'Cerveza',
      kind: 'good',
      quantity: '2',
      unitPrice: '150.00',
      tax: 'itbis18',
      discount: { mode: 'percent', value: '20' },
    },
    {
      name: 'Pan',
      kind: 'good',
      quantity: '1',
      unitPrice: '200.00',
      tax: 'exempt',
      discount: { mode: 'amount', value: '50' },
      surcharge: { mode: 'amount', value: '5' },
    },
  ],
};

// 2 × 150 = 300 less 20% (60) is 240, taxed: ITBIS 43.20. The bread is 200 − 50 + 5 = 155, exempt.
const DISCOUNTED_AMOUNTS = {
  lines: [
    { amount: '240.00', discount: '60.00' },
    { amount: '155.00', discount: '50.00', surcharge: '5.00' },
  ],
  totals: { taxed: '240.00', exempt: '155.00', itbis: '43.20', total: '438.20' },
};

describe('a sale priced in another currency', () => {
  const currency = { code: 'USD', rate: '58.5000' };
  // US$2.50 and US$2.49 at 58.5000, in DOP: rounded to the centavo, and not.
  const SALE = {
    type: '32',
    incomeType: '01',
    payment: { type: 'cash' },
    currency,
    lines: [
      { name: 'Café', kind: 'good', quantity: '2', unitPrice: '146.25', tax: 'itbis18' },
      { name: 'Jugo', kind: 'good', quantity: '1', unitPrice: '145.67', tax: 'exempt' },
    ],
  };
  const OTHER = {
    code: 'USD',
    rate: '58.5000',
    totals: { taxed: '5.00', exempt: '2.49', itbis: '0.90', total: '8.39' },
    lines: [
      { unitPrice: '2.50', amount: '5.00' },
      { unitPrice: '2.49', amount: '2.49' },
    ],
    adjustments: [],
  };

  it('states it in the preview, the answer, the document and the print, DOP unchanged', async () => {
    const { preview } = documentPreviewResponseSchema.parse(
      (await api().post('/documents/preview', SALE)).body,
    );
    const res = await api().post('/invoices', SALE, 'usd-1');

    expect(res.status).toBe(201);
    const created = apiDocumentResponseSchema.parse(res.body);
    expect(preview.otherCurrency).toEqual(OTHER);
    expect(created.otherCurrency).toEqual(OTHER);
    expect(created.totals).toEqual(preview.totals);
    expect(created.total).toBe('490.82');

    const path = `/documents/${created.documentId}`;
    const { document } = apiDocumentDetailResponseSchema.parse((await api().get(path)).body);
    expect(document.otherCurrency).toEqual(OTHER);
    const { print } = printedDocumentResponseSchema.parse((await api().get(`${path}/print`)).body);
    expect(print.otherCurrency).toEqual(OTHER);
    const xml = await api().get(`${path}/xml`);
    expect(await dgiiXsdErrors('32', xml.text, { signed: true })).toEqual([]);
  });

  it('adds nothing to a document in pesos', async () => {
    const res = await api().post('/invoices', EXAMPLES.invoices, 'dop-1');

    expect(res.body).not.toHaveProperty('otherCurrency');
    const { documentId } = apiDocumentResponseSchema.parse(res.body);
    const print = await api().get(`/documents/${documentId}/print`);
    expect((print.body as { print: object }).print).not.toHaveProperty('otherCurrency');
  });

  it.each([
    ['credit-notes', EXAMPLES['credit-notes']],
    ['debit-notes', EXAMPLES['debit-notes']],
    ['other', EXAMPLES.other],
  ])('takes it on %s too', async (route, body) => {
    const res = await api().post(`/${route}`, { ...body, currency }, `fx-${route}`);

    expect(res.status).toBe(201);
    expect(apiDocumentResponseSchema.parse(res.body).otherCurrency).toMatchObject(currency);
  });

  it('compares expectedTotal in DOP', async () => {
    const res = await api().post('/invoices', { ...SALE, expectedTotal: '8.39' }, 'usd-2');

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.code).toBe('TOTAL_MISMATCH');
  });

  describe('with its amounts in that currency', () => {
    const inDollars = { ...currency, amountsIn: 'currency' };
    const sale = {
      ...SALE,
      currency: inDollars,
      lines: [{ name: 'Café', kind: 'good', quantity: '1000', unitPrice: '2.49', tax: 'exempt' }],
    };

    it('states 1,000 units of 2.49 as exactly 2,490.00', async () => {
      const res = await api().post('/invoices', { ...sale, expectedTotal: '2490' }, 'usd-10');

      expect(res.status).toBe(201);
      expect(apiDocumentResponseSchema.parse(res.body)).toMatchObject({
        total: '145665.00',
        otherCurrency: {
          totals: { total: '2490.00' },
          lines: [{ unitPrice: '2.49', amount: '2490.00' }],
        },
      });
    });

    it('is the document its DOP amounts would be', async () => {
      const pesos = await api().post('/documents/preview', {
        ...sale,
        currency,
        lines: [{ ...sale.lines[0], unitPrice: '145.665' }],
      });
      const dollars = await api().post('/documents/preview', sale);

      expect(dollars.status).toBe(200);
      expect(dollars.body).toEqual(pesos.body);
    });

    it('refuses another expectedTotal, compared in that currency, with both totals', async () => {
      const res = await api().post('/documents/preview', { ...sale, expectedTotal: '145665' });

      expect(res.status).toBe(409);
      expect(apiErrorBodySchema.parse(res.body).error).toMatchObject({
        code: 'TOTAL_MISMATCH',
        message: expect.stringContaining('USD 2,490.00') as string,
        details: {
          totals: { total: '145665.00' },
          otherCurrency: { totals: { total: '2490.00' } },
        },
      });
    });

    it('asks for the buyer from DOP 250,000, not from 250,000 of the currency', async () => {
      const res = await api().post('/documents/preview', {
        ...sale,
        lines: [{ ...sale.lines[0], unitPrice: '5.00' }],
      });

      expect(res.status).toBe(400);
      expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['buyer.rnc']);
    });

    it('is refused without a currency and a rate, never read as pesos', async () => {
      const res = await api().post('/documents/preview', {
        ...sale,
        currency: { amountsIn: 'currency' },
      });

      expect(res.status).toBe(400);
      expect(Object.keys(apiErrorBodySchema.parse(res.body).error.fields!)).toEqual(
        expect.arrayContaining(['currency.code', 'currency.rate']),
      );
    });

    it('is credited in full from the lines the document answers, in that currency', async () => {
      const mixed = {
        ...sale,
        pricesIncludeTax: true,
        lines: [
          {
            ...sale.lines[0],
            tax: 'itbis18',
            quantity: '7',
            discount: { mode: 'amount', value: '0.33' },
          },
          { ...sale.lines[0], quantity: '3', unitPrice: '1.07' },
        ],
      };
      const issued = apiDocumentResponseSchema.parse(
        (await api().post('/invoices', mixed, 'usd-11')).body,
      );
      const { document } = apiDocumentDetailResponseSchema.parse(
        (await api().get(`/documents/${issued.documentId}`)).body,
      );
      expect(document.pricedInOtherCurrency!.lines.map((l) => l.unitPrice)).toEqual([
        '2.49',
        '1.07',
      ]);

      const note = await api().post(
        '/credit-notes',
        {
          incomeType: '01',
          payment: { type: 'cash' },
          pricesIncludeTax: true,
          currency: inDollars,
          lines: document.pricedInOtherCurrency!.lines,
          reference: { ncf: issued.encf, issuedOn: document.issuedOn, modification: 'void' },
        },
        'usd-12',
      );

      expect(note.status).toBe(201);
      const credited = apiDocumentResponseSchema.parse(note.body);
      expect(credited.total).toBe(issued.total);
      expect(credited.otherCurrency).toEqual(issued.otherCurrency);
    });
  });

  it('refuses an Idempotency-Key reused with another rate', async () => {
    expect((await api().post('/invoices', SALE, 'usd-3')).status).toBe(201);

    const again = await api().post(
      '/invoices',
      { ...SALE, currency: { ...currency, rate: '59' } },
      'usd-3',
    );

    expect(again.status).toBe(409);
  });

  it.each([
    ['the peso', { code: 'DOP', rate: '1' }, 'currency.code'],
    ['an unlisted code', { code: 'ARS', rate: '1' }, 'currency.code'],
    ['no code', { code: '', rate: '58' }, 'currency.code'],
    ['no rate', { code: 'USD' }, 'currency.rate'],
    ['a rate of zero', { code: 'USD', rate: '0' }, 'currency.rate'],
    ['a rate as a number', { code: 'USD', rate: 58.5 }, 'currency.rate'],
    ['too many decimals', { code: 'USD', rate: '58.50001' }, 'currency.rate'],
    ['too many integers', { code: 'USD', rate: '1000' }, 'currency.rate'],
  ])('refuses %s with 400 naming the field', async (_case, refused, field) => {
    for (const res of [
      await api().post('/invoices', { ...SALE, currency: refused }, 'usd-bad'),
      await api().post('/documents/preview', { ...SALE, currency: refused }),
    ]) {
      expect(res.status).toBe(400);
      expect(Object.keys(apiErrorBodySchema.parse(res.body).error.fields!)).toContain(field);
    }
  });

  it('previews what issuing refuses: an unidentified consumer invoice from DOP 250,000', async () => {
    const res = await api().post('/documents/preview', {
      ...SALE,
      lines: [{ ...SALE.lines[0], quantity: '2000' }],
    });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['buyer.rnc']);
  });
});

describe('the conformance cases an integrator checks its arithmetic against', () => {
  interface ConformanceCase {
    name: string;
    request: { type?: string; lines: object[] } & Record<string, unknown>;
    expected?: unknown;
    refused?: string[];
  }
  /** What a case leaves out for the preview to accept it: a buyer, an income type, a payment, names. */
  const requestOf = ({ request }: ConformanceCase) => ({
    type: '31',
    incomeType: '01',
    payment: { type: 'cash' },
    buyer: { name: 'Cliente de prueba', rnc: '101000002' },
    ...request,
    lines: request.lines.map((line, index) => ({
      name: `Producto ${index + 1}`,
      kind: 'good',
      ...line,
    })),
  });

  it('is served without a key, as the documentation is', async () => {
    const res = await request(app).get('/v1/conformance/totals.json');

    expect(res.status).toBe(200);
    expect((res.body as { cases: unknown[] }).cases.length).toBeGreaterThan(200);
  });

  it('is what the preview answers, for every case: the same amounts, the same refusals', async () => {
    const { cases } = (await request(app).get('/v1/conformance/totals.json')).body as {
      cases: ConformanceCase[];
    };
    // Every case at once: a failure names the case, not just the first one that differs.
    const differences: string[] = [];

    for (const testCase of cases) {
      const res = await api().post('/documents/preview', requestOf(testCase));
      if (testCase.refused) {
        const fields = Object.keys(apiErrorBodySchema.parse(res.body).error.fields ?? {});
        const missing = testCase.refused.filter((path) => !fields.includes(path));
        if (res.status !== 400 || missing.length > 0) {
          differences.push(`${testCase.name}: ${res.status}, missing ${missing.join(', ')}`);
        }
      } else if (res.status !== 200) {
        differences.push(`${testCase.name}: ${res.status} ${JSON.stringify(res.body)}`);
      } else {
        const { totals, lines, adjustments } = documentPreviewResponseSchema.parse(
          res.body,
        ).preview;
        const answered = JSON.stringify({ lines, adjustments, totals });
        if (answered !== JSON.stringify(testCase.expected)) {
          differences.push(
            `${testCase.name}: ${answered} but expected ${JSON.stringify(testCase.expected)}`,
          );
        }
      }
    }

    expect(differences).toEqual([]);
    expect(cases.some((testCase) => testCase.refused)).toBe(true);
  }, 120_000);

  it('has cases for what each rule of the algorithm says, with and without ITBIS in the prices', async () => {
    const { cases } = (await request(app).get('/v1/conformance/totals.json')).body as {
      cases: ConformanceCase[];
    };
    const has = (predicate: (c: ConformanceCase) => boolean) => cases.some(predicate);
    const lines = (c: ConformanceCase) => c.request.lines as Record<string, unknown>[];

    expect(
      has((c) => c.request.pricesIncludeTax === true && lines(c).some((l) => l.discount)),
    ).toBe(true);
    expect(has((c) => lines(c).some((l) => l.surcharge))).toBe(true);
    expect(has((c) => Boolean(c.request.legalTip) && lines(c).some((l) => l.discount))).toBe(true);
    expect(
      has((c) => Array.isArray(c.request.adjustments) && lines(c).some((l) => l.discount)),
    ).toBe(true);
  });
});

describe('a line’s own discount and surcharge through the API', () => {
  it('answers each line’s amount, discount and surcharge in the preview', async () => {
    const res = await api().post('/documents/preview', DISCOUNTED_TICKET);

    expect(res.status).toBe(200);
    const { preview } = documentPreviewResponseSchema.parse(res.body);
    expect(preview.lines).toEqual(DISCOUNTED_AMOUNTS.lines);
    expect(preview.totals).toEqual(DISCOUNTED_AMOUNTS.totals);
  });

  it('answers the same when it issues, read from the signed document', async () => {
    const res = await api().post('/invoices', DISCOUNTED_TICKET, 'mesa-3');

    expect(res.status).toBe(201);
    const created = apiDocumentResponseSchema.parse(res.body);
    expect(created.lines).toEqual(DISCOUNTED_AMOUNTS.lines);
    expect(created.adjustments).toEqual([]);
    expect(created.totals).toEqual(DISCOUNTED_AMOUNTS.totals);
    const [kept] = await runWithTenant(organizationId, () => EcfDocument.find().lean());
    expect(await dgiiXsdErrors('32', kept!.xml, { signed: true })).toEqual([]);
  });

  it('answers the global adjustments in the issue answer too, as the preview does', async () => {
    const body = { ...DISCOUNTED_TICKET, adjustments: EXAMPLES.restaurant.adjustments };
    const { preview } = documentPreviewResponseSchema.parse(
      (await api().post('/documents/preview', body)).body,
    );

    const created = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', body, 'mesa-4')).body,
    );

    expect({
      lines: created.lines,
      adjustments: created.adjustments,
      totals: created.totals,
    }).toEqual(preview);
  });

  it('prints them: the print data gives each line’s discount and surcharge', async () => {
    const { documentId } = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', DISCOUNTED_TICKET, 'mesa-5')).body,
    );

    const { print } = printedDocumentResponseSchema.parse(
      (await api().get(`/documents/${documentId}/print`)).body,
    );

    expect(
      print.lines.map(({ discount, surcharge, amount }) => ({ discount, surcharge, amount })),
    ).toEqual([
      { discount: '60.00', surcharge: undefined, amount: '240.00' },
      { discount: '50.00', surcharge: '5.00', amount: '155.00' },
    ]);
  });

  it('refuses a discount that is more than its line, naming the line', async () => {
    const body = {
      ...DISCOUNTED_TICKET,
      lines: [{ ...DISCOUNTED_TICKET.lines[1]!, discount: { mode: 'amount', value: '200.01' } }],
    };

    const res = await api().post('/documents/preview', body);

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty([
      'lines.0.discount.value',
    ]);
  });
});

describe('expectedTotal', () => {
  const ticket = { ...DISCOUNTED_TICKET, externalRef: 'mesa-9' };
  const issued = () => runWithTenant(organizationId, () => EcfDocument.countDocuments());

  it('issues when the total is the one BillingSoft states', async () => {
    const res = await api().post('/invoices', { ...ticket, expectedTotal: '438.20' }, 'k1');

    expect(res.status).toBe(201);
    expect(apiDocumentResponseSchema.parse(res.body).total).toBe('438.20');
  });

  it('reads a total as a number: 438.2 is 438.20', async () => {
    const res = await api().post('/invoices', { ...ticket, expectedTotal: '438.2' }, 'k1');

    expect(res.status).toBe(201);
  });

  it('refuses, issuing nothing, when it is not, answering BillingSoft’s totals', async () => {
    const res = await api().post('/invoices', { ...ticket, expectedTotal: '438.19' }, 'k1');

    expect(res.status).toBe(409);
    const { error } = apiErrorBodySchema.parse(res.body);
    expect(error.code).toBe('TOTAL_MISMATCH');
    expect(error.details).toEqual({ expectedTotal: '438.19', totals: DISCOUNTED_AMOUNTS.totals });
    expect(await issued()).toBe(0);
  });

  it('consumes no e-NCF: the next document gets the first number', async () => {
    await api().post('/invoices', { ...ticket, expectedTotal: '1.00' }, 'k1');

    const res = await api().post('/invoices', { ...ticket, expectedTotal: '438.20' }, 'k2');

    expect(apiDocumentResponseSchema.parse(res.body).encf).toBe('E320000000001');
  });

  it('lets the same Idempotency-Key be used again once the total is right', async () => {
    expect((await api().post('/invoices', { ...ticket, expectedTotal: '1.00' }, 'k1')).status).toBe(
      409,
    );

    const res = await api().post('/invoices', { ...ticket, expectedTotal: '438.20' }, 'k1');

    expect(res.status).toBe(201);
    expect(await issued()).toBe(1);
  });

  it('is checked by the preview too, which accepts the body a point of sale issues', async () => {
    const wrong = await api().post('/documents/preview', { ...ticket, expectedTotal: '438.19' });
    const right = await api().post('/documents/preview', { ...ticket, expectedTotal: '438.20' });

    expect(wrong.status).toBe(409);
    expect(apiErrorBodySchema.parse(wrong.body).error.code).toBe('TOTAL_MISMATCH');
    expect(right.status).toBe(200);
  });

  it('checks a document that is not valid for what is wrong with it, not for its total', async () => {
    const res = await api().post('/invoices', {
      ...ticket,
      lines: [{ ...ticket.lines[0]!, discount: { mode: 'percent', value: '101' } }],
      expectedTotal: '1.00',
    });

    expect(res.status).toBe(400);
  });

  it.each(['438.201', 'abc', '-1.00'])('refuses %s as a total', async (expectedTotal) => {
    const res = await api().post('/invoices', { ...ticket, expectedTotal }, 'k1');

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['expectedTotal']);
  });
});

describe('previewing a note', () => {
  /** An invoice of DOP 2,950.00 that reached DGII, which a note can modify. */
  async function accepted() {
    const { documentId } = apiDocumentResponseSchema.parse(
      (await api().post('/invoices', EXAMPLES.invoices, 'sale')).body,
    );
    await api().post(`/documents/${documentId}/refresh-status`);
    return documentId;
  }
  const note = (unitPrice: string) => ({
    ...EXAMPLES['credit-notes'],
    type: '34',
    lines: [{ ...EXAMPLES['credit-notes'].lines[0], unitPrice }],
  });

  it('refuses, as issuing does, a credit note that credits more than the document has left', async () => {
    await accepted();

    const res = await api().post('/documents/preview', note('2500.01'));

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields?.lines).toContain('would credit');
  });

  it('refuses it counting the notes already issued', async () => {
    await accepted();
    expect((await api().post('/credit-notes', note('2000.00'), 'n1')).status).toBe(201);

    const res = await api().post('/documents/preview', note('600.00'));

    expect(res.status).toBe(400);
  });

  it('accepts one within what is left, and issues nothing', async () => {
    await accepted();

    const res = await api().post('/documents/preview', note('2500.00'));

    expect(res.status).toBe(200);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(1);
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
