import {
  activeCertificateResponseSchema,
  apiCertificationResponseSchema,
  certificateListResponseSchema,
  certificateResponseSchema,
  createdApiKeyResponseSchema,
  embedSessionResponseSchema,
  embedTokenResponseSchema,
  ORGANIZATION_HEADER,
  partnerOrganizationResponseSchema,
  type CreateEmbedSessionRequest,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders, type TestClock } from '../../../test/app';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { runAsPlatform } from '../../tenancy/tenantContext';
import { EXAMPLES } from '../api/operations';
import { ApiClient } from '../apiClients/apiClient.model';
import { AuditEvent } from '../audit/auditEvent.model';
import { Organization } from '../organizations/organization.model';
import { EmbedSession } from './embedSession.model';
import { EXCHANGE_TTL_MS, TOKEN_IDLE_MS, TOKEN_MAX_MS } from './embedSessions';

useTestDatabase();

const platform = { reason: 'test', actor: 'test', logger: pino({ level: 'silent' }) };
const inPlatform = <T>(fn: () => Promise<T>) => runAsPlatform(platform, fn);

const FRAME = 'https://app.pilloto.example';
const MINUTE = 60_000;

let app: Express;
let clock: TestClock;
let partnerKey: string;
let partnerKeyId: string;
let customerId: string;
let otherCustomerId: string;

/** The partner's server, with its API key, acting for `customer` (or for itself). */
const v1 = (customer?: string) => {
  const withKey = (req: request.Test) => {
    req.set('Authorization', `Bearer ${partnerKey}`);
    if (customer) req.set(ORGANIZATION_HEADER, customer);
    return req;
  };
  return {
    get: (path: string) => withKey(request(app).get(`/v1${path}`)),
    post: (path: string, body: object = {}) => withKey(request(app).post(`/v1${path}`)).send(body),
  };
};

/** The component's page, with the token of a session: what its browser sends. */
const component = (token: string) => {
  const withToken = (req: request.Test) =>
    req.set(browserHeaders).set('Authorization', `Bearer ${token}`);
  return {
    get: (path: string) => withToken(request(app).get(`/api/embed${path}`)),
    post: (path: string, body: object = {}) =>
      withToken(request(app).post(`/api/embed${path}`)).send(body),
    put: (path: string, body: object = {}) =>
      withToken(request(app).put(`/api/embed${path}`)).send(body),
  };
};

const secretOf = (url: string) => new URL(url).hash.slice(1);

/** What the browser's page does with a session's URL: trades the fragment's secret for a token. */
const exchange = (secret: string, origin?: string) =>
  request(app)
    .post('/api/embed/exchange')
    .set(browserHeaders)
    .send({ secret, ...(origin && { origin }) });

/** The partner's server asks for a session; the secret of the URL it answers. */
async function createSession(customer: string | undefined, body: object) {
  const res = await v1(customer).post('/certification/sessions', body);
  expect(res.status).toBe(201);
  return secretOf(embedSessionResponseSchema.parse(res.body).url);
}

/** A session for `customer`, opened as its browser would: the token it works with. */
async function openSession(
  customer: string | undefined,
  options: Partial<CreateEmbedSessionRequest> = { origin: FRAME },
) {
  const exchanged = await exchange(await createSession(customer, options), options.origin);
  expect(exchanged.status).toBe(200);
  return embedTokenResponseSchema.parse(exchanged.body).token;
}

const uploadBody = (fixture = createTestP12()) => ({
  p12: fixture.p12.toString('base64'),
  password: TEST_P12_PASSWORD,
});

beforeEach(async () => {
  const context = billingTestApp();
  ({ app, clock } = context);
  const partner = await billingOrganization(context, '131000001');
  await Organization.updateOne({ _id: partner.organizationId }, { plan: 'partner' });
  const issued = createdApiKeyResponseSchema.parse(
    (await partner.admin.post('/api-keys', { name: 'Pilloto' })).body,
  );
  partnerKey = issued.key;
  partnerKeyId = issued.apiKey.id;
  const provision = async (rnc: string, externalRef: string) => {
    const res = await v1().post('/partner/organizations', {
      ...EXAMPLES.customer,
      rnc,
      externalRef,
    });
    expect(res.status).toBe(201);
    return partnerOrganizationResponseSchema.parse(res.body).organization.id;
  };
  customerId = await provision('131000050', 'cust-1');
  otherCustomerId = await provision('131000051', 'cust-2');
});

describe('POST /v1/certification/sessions', () => {
  it('gives the partner a URL for the component, with the one-time secret only in its fragment', async () => {
    const res = await v1(customerId).post('/certification/sessions', {
      origin: FRAME,
      locale: 'en',
    });

    expect(res.status).toBe(201);
    const { url, expiresAt } = embedSessionResponseSchema.parse(res.body);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('http://app.localhost:3000');
    expect(parsed.pathname).toBe('/embed/certification');
    expect(parsed.search).toBe(`?lang=en&origin=${encodeURIComponent(FRAME)}`);
    expect(parsed.hash.length).toBeGreaterThan(20);
    expect(new Date(expiresAt).getTime() - clock.now().getTime()).toBe(EXCHANGE_TTL_MS);
  });

  it('stores only a hash of the secret, for the customer, under the key that asked', async () => {
    const secret = await createSession(customerId, { origin: FRAME });

    const sessions = await inPlatform(() => EmbedSession.find().lean());

    expect(sessions).toHaveLength(1);
    expect(JSON.stringify(sessions)).not.toContain(secret);
    expect(String(sessions[0]!.organizationId)).toBe(customerId);
    expect(String(sessions[0]!.apiClientId)).toBe(partnerKeyId);
  });

  it('is audited in the customer’s trail, with the person the partner says will use it', async () => {
    const user = {
      name: 'Lucía Pérez',
      email: 'lucia@pilloto.example',
      role: 'partner_staff',
    } as const;
    await createSession(customerId, { origin: FRAME, user });

    const events = await inPlatform(() =>
      AuditEvent.find({ action: 'embed.session_created' }).lean(),
    );

    expect(events).toHaveLength(1);
    expect(String(events[0]!.organizationId)).toBe(customerId);
    expect(events[0]!.actor).toBe(`apiClient:${partnerKeyId}`);
    expect(events[0]!.details).toMatchObject({
      components: ['certificate', 'certification'],
      for: user,
    });
  });

  it('needs the frame’s origin or a page to return to, and a valid origin and color', async () => {
    for (const body of [
      {},
      { origin: 'https://app.pilloto.example/path' },
      { origin: 'http://pilloto.example' },
      { origin: FRAME, accentColor: 'blue' },
      { origin: FRAME, components: [] },
      { origin: FRAME, components: ['documents'] },
    ]) {
      expect((await v1(customerId).post('/certification/sessions', body)).status).toBe(400);
    }
    await createSession(customerId, { origin: 'http://localhost:5173' });
    await createSession(customerId, { returnUrl: 'https://app.pilloto.example/ok' });
  });

  it('is refused for an Organization that is not the partner’s customer', async () => {
    const stranger = new Types.ObjectId().toString();

    expect((await v1(stranger).post('/certification/sessions', { origin: FRAME })).status).toBe(
      404,
    );
  });

  it('is refused without an API key', async () => {
    const res = await request(app).post('/v1/certification/sessions').send({ origin: FRAME });

    expect(res.status).toBe(401);
  });
});

describe('POST /api/embed/exchange', () => {
  it('trades the secret for a token, with what the session was made to show', async () => {
    const secret = await createSession(customerId, {
      origin: FRAME,
      components: ['certification'],
      accentColor: '#1a73e8',
    });

    const res = await exchange(secret, FRAME);

    expect(res.status).toBe(200);
    const token = embedTokenResponseSchema.parse(res.body);
    expect(token).toMatchObject({
      components: ['certification'],
      accentColor: '#1a73e8',
    });
    expect(new Date(token.expiresAt).getTime() - clock.now().getTime()).toBe(TOKEN_IDLE_MS);
    expect(JSON.stringify(await inPlatform(() => EmbedSession.find().lean()))).not.toContain(
      token.token,
    );
  });

  it('works once: a second exchange of the same secret is refused', async () => {
    const secret = await createSession(customerId, { origin: FRAME });

    expect((await exchange(secret, FRAME)).status).toBe(200);
    expect((await exchange(secret, FRAME)).status).toBe(401);
  });

  it('gives only one token when the same secret is traded at once', async () => {
    const secret = await createSession(customerId, { origin: FRAME });

    const statuses = (
      await Promise.all(Array.from({ length: 5 }, () => exchange(secret, FRAME)))
    ).map((res) => res.status);

    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.filter((status) => status === 401)).toHaveLength(4);
  });

  it('is refused from a page other than the session’s origin, without using the secret up', async () => {
    const secret = await createSession(customerId, { origin: FRAME });

    expect((await exchange(secret, 'https://evil.example')).status).toBe(403);
    expect((await exchange(secret)).status).toBe(403);
    expect((await exchange(secret, FRAME)).status).toBe(200);
  });

  it('opens a session made to be a page of its own only when no frame is named', async () => {
    const secret = await createSession(customerId, {
      returnUrl: 'https://app.pilloto.example/done',
    });

    expect((await exchange(secret, FRAME)).status).toBe(403);
    const res = await exchange(secret);
    expect(res.status).toBe(200);
    expect(embedTokenResponseSchema.parse(res.body).returnUrl).toBe(
      'https://app.pilloto.example/done',
    );
  });

  it('is refused for a secret that expired, that never existed, or that is too short', async () => {
    const secret = await createSession(customerId, { origin: FRAME });

    clock.advance(EXCHANGE_TTL_MS + MINUTE);

    expect((await exchange(secret, FRAME)).status).toBe(401);
    expect((await exchange('x'.repeat(43), FRAME)).status).toBe(401);
    expect((await exchange('short', FRAME)).status).toBe(400);
  });
});

describe('the token', () => {
  it('works while it is used, and stops after a quiet moment', async () => {
    const token = await openSession(customerId);

    clock.advance(TOKEN_IDLE_MS - MINUTE);
    expect((await component(token).get('/certificates')).status).toBe(200);
    clock.advance(TOKEN_IDLE_MS - MINUTE);
    expect((await component(token).get('/certificates')).status).toBe(200);
    clock.advance(TOKEN_IDLE_MS + MINUTE);

    expect((await component(token).get('/certificates')).status).toBe(401);
  });

  it('stops at its maximum life, however busy it is', async () => {
    const token = await openSession(customerId);

    for (let elapsed = 20 * MINUTE; elapsed < TOKEN_MAX_MS; elapsed += 20 * MINUTE) {
      clock.advance(20 * MINUTE);
      expect((await component(token).get('/certificates')).status).toBe(200);
    }
    clock.advance(20 * MINUTE);

    expect((await component(token).get('/certificates')).status).toBe(401);
  });

  it('stops when the partner’s key is revoked', async () => {
    const token = await openSession(customerId);

    await inPlatform(() => ApiClient.updateOne({ _id: partnerKeyId }, { isActive: false }));

    expect((await component(token).get('/certificates')).status).toBe(401);
  });

  it('stops when the Organization is no longer the partner’s customer', async () => {
    const token = await openSession(customerId);

    await inPlatform(() =>
      Organization.updateOne(
        { _id: customerId },
        { $unset: { partnerId: 1 } },
        { overwriteImmutable: true },
      ),
    );

    expect((await component(token).get('/certificates')).status).toBe(401);
  });

  it('is refused when missing, unknown, or not a bearer token', async () => {
    const without = await request(app).get('/api/embed/certificates').set(browserHeaders);
    const basic = await request(app)
      .get('/api/embed/certificates')
      .set(browserHeaders)
      .set('Authorization', 'Basic abc');

    expect(without.status).toBe(401);
    expect(basic.status).toBe(401);
    expect((await component('not-a-token').get('/certificates')).status).toBe(401);
  });

  it('is no key of the API, and no session of the dashboard', async () => {
    const token = await openSession(customerId);

    const asKey = await request(app).get('/v1/certificate').set('Authorization', `Bearer ${token}`);
    const onDashboard = await request(app)
      .get('/api/certificates')
      .set(browserHeaders)
      .set('Authorization', `Bearer ${token}`);

    expect(asKey.status).toBe(401);
    expect(onDashboard.status).toBe(401);
  });
});

describe('what the component may do', () => {
  it('uploads the customer’s certificate, which the partner then sees through its key', async () => {
    const token = await openSession(customerId);

    const uploaded = await component(token).post('/certificates', uploadBody());

    expect(uploaded.status).toBe(201);
    expect(certificateResponseSchema.parse(uploaded.body).certificate.uploadedBy).toBe('Pilloto');
    const active = await v1(customerId).get('/certificate');
    expect(activeCertificateResponseSchema.parse(active.body).certificate).not.toBeNull();
    const listed = await component(token).get('/certificates');
    expect(certificateListResponseSchema.parse(listed.body).active).not.toBeNull();
  });

  it('records the person using the component in the audit of an upload', async () => {
    const user = { name: 'Marta', role: 'customer' } as const;
    const token = await openSession(customerId, { origin: FRAME, user });

    await component(token).post('/certificates', uploadBody());

    const events = await inPlatform(() =>
      AuditEvent.find({ action: 'certificate.uploaded' }).lean(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.actor).toBe(`apiClient:${partnerKeyId}`);
    expect(events[0]!.details).toMatchObject({ by: user });
  });

  it('rejects a certificate with the wrong password, and never echoes the password', async () => {
    const token = await openSession(customerId);

    const res = await component(token).post('/certificates', {
      ...uploadBody(),
      password: 'otra clave',
    });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('otra clave');
  });

  it('keeps the DGII portal password, and starts and pauses the automated certification', async () => {
    const token = await openSession(customerId);

    expect((await component(token).get('/certification')).status).toBe(200);
    const saved = await component(token).put('/certification/automation/password', {
      password: 'contraseña del portal',
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('contraseña del portal');
    expect((await component(token).post('/certification/automation/pause')).status).toBe(200);

    const { process } = apiCertificationResponseSchema.parse(
      (await v1(customerId).get('/certification')).body,
    );
    expect(process.status).not.toBe('not_started');
  });

  it('does not offer the guided certification, nor anything else of the dashboard', async () => {
    const token = await openSession(customerId);

    for (const [method, path] of [
      ['post', '/certification/start'],
      ['post', '/certification/mode'],
      ['post', '/certification/simulation/advance'],
      ['get', '/documents'],
      ['get', '/organization'],
      ['get', '/api-keys'],
    ] as const) {
      const res =
        method === 'get' ? await component(token).get(path) : await component(token).post(path, {});
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it('shows only the components its session was made for', async () => {
    const certificateOnly = await openSession(customerId, {
      origin: FRAME,
      components: ['certificate'],
    });
    const certificationOnly = await openSession(customerId, {
      origin: FRAME,
      components: ['certification'],
    });

    expect((await component(certificateOnly).get('/certificates')).status).toBe(200);
    expect((await component(certificateOnly).get('/certification')).status).toBe(403);
    expect((await component(certificationOnly).get('/certification')).status).toBe(200);
    expect((await component(certificationOnly).get('/certificates')).status).toBe(403);
    expect((await component(certificationOnly).post('/certificates', uploadBody())).status).toBe(
      403,
    );
  });

  it('reaches only its own customer: another’s certificate is never seen nor replaced', async () => {
    const other = await openSession(otherCustomerId);
    expect((await component(other).post('/certificates', uploadBody())).status).toBe(201);
    const token = await openSession(customerId);

    const listed = certificateListResponseSchema.parse(
      (await component(token).get('/certificates')).body,
    );

    expect(listed.active).toBeNull();
    expect(listed.superseded).toHaveLength(0);
  });

  it('serves a partner’s own Organization, too, without touching its customers’ certificates', async () => {
    const token = await openSession(undefined);

    expect((await component(token).post('/certificates', uploadBody())).status).toBe(201);
    expect(
      activeCertificateResponseSchema.parse((await v1(customerId).get('/certificate')).body)
        .certificate,
    ).toBeNull();
  });
});
