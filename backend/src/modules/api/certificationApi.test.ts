import {
  activeCertificateResponseSchema,
  apiCertificationResponseSchema,
  certificateResponseSchema,
  createdApiKeyResponseSchema,
  ORGANIZATION_HEADER,
  partnerOrganizationListResponseSchema,
  partnerOrganizationResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { WebhookDeliveryRecord } from '../webhooks/webhook.model';
import { EXAMPLES } from './operations';

useTestDatabase();

const PORTAL_PASSWORD = 'contraseña del portal';

let app: Express;
let partnerKey: string;
let customerId: string;

/** The partner's server, acting for its customer. */
const api = {
  get: (path: string) =>
    request(app)
      .get(`/v1${path}`)
      .set('Authorization', `Bearer ${partnerKey}`)
      .set(ORGANIZATION_HEADER, customerId),
  post: (path: string, body: object = {}) =>
    request(app)
      .post(`/v1${path}`)
      .set('Authorization', `Bearer ${partnerKey}`)
      .set(ORGANIZATION_HEADER, customerId)
      .send(body),
  put: (path: string, body: object = {}) =>
    request(app)
      .put(`/v1${path}`)
      .set('Authorization', `Bearer ${partnerKey}`)
      .set(ORGANIZATION_HEADER, customerId)
      .send(body),
};

const certificateBody = (password = TEST_P12_PASSWORD) => ({
  p12: createTestP12().p12.toString('base64'),
  password,
});

beforeEach(async () => {
  const context = billingTestApp();
  ({ app } = context);
  const partner = await billingOrganization(context, '131000001');
  await Organization.updateOne({ _id: partner.organizationId }, { plan: 'partner' });
  partnerKey = createdApiKeyResponseSchema.parse(
    (await partner.admin.post('/api-keys', { name: 'Pilloto' })).body,
  ).key;
  const provisioned = await request(app)
    .post('/v1/partner/organizations')
    .set('Authorization', `Bearer ${partnerKey}`)
    .send({ ...EXAMPLES.customer, rnc: '131000050' });
  customerId = partnerOrganizationResponseSchema.parse(provisioned.body).organization.id;
});

describe('the digital certificate, through the API', () => {
  it('is none before one is uploaded, then the one that was, without its key', async () => {
    expect(activeCertificateResponseSchema.parse((await api.get('/certificate')).body)).toEqual({
      certificate: null,
    });

    const uploaded = await api.post('/certificate', certificateBody());

    expect(uploaded.status).toBe(201);
    const { certificate } = certificateResponseSchema.parse(uploaded.body);
    expect(certificate).toMatchObject({ uploadedBy: 'Pilloto', state: 'valid' });
    expect(JSON.stringify(uploaded.body)).not.toMatch(/p12|password|privateKey/i);
    expect(
      activeCertificateResponseSchema.parse((await api.get('/certificate')).body).certificate,
    ).toMatchObject({ id: certificate.id, fingerprint: certificate.fingerprint });
  });

  it('is refused with the wrong password, which is not echoed back', async () => {
    const res = await api.post('/certificate', certificateBody('otra clave'));

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('otra clave');
  });

  it('tells the customer’s webhook of an upload, with who holds it and until when, and no key', async () => {
    expect((await api.put('/webhook', { url: 'https://8.8.8.8/hooks/pilloto' })).status).toBe(200);

    await api.post('/certificate', certificateBody());

    const deliveries = await runWithTenant(new Types.ObjectId(customerId), () =>
      WebhookDeliveryRecord.find({ type: 'certificate.uploaded' }).lean(),
    );
    expect(deliveries).toHaveLength(1);
    const event = JSON.parse(deliveries[0]!.body) as { organizationId: string; data: object };
    expect(event.organizationId).toBe(customerId);
    expect(event.data).toEqual({
      holder: expect.any(String) as string,
      validTo: expect.any(String) as string,
    });
    expect(deliveries[0]!.body).not.toContain(certificateBody().p12.slice(0, 40));
  });
});

describe('the DGII certification, through the API', () => {
  it('has not started until the portal password is given', async () => {
    const res = await api.get('/certification');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(apiCertificationResponseSchema.parse(res.body)).toEqual({
      process: { status: 'not_started' },
    });
  });

  it('starts with the password, runs when told to, and pauses', async () => {
    await api.post('/certificate', certificateBody());

    const saved = await api.put('/certification/portal-password', { password: PORTAL_PASSWORD });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(PORTAL_PASSWORD);
    expect(apiCertificationResponseSchema.parse(saved.body).process).toMatchObject({
      status: 'needs_action',
      phase: 'idle',
      stage: 'requirements',
    });

    const running = await api.post('/certification/start');
    expect(apiCertificationResponseSchema.parse(running.body).process).toMatchObject({
      status: 'in_progress',
      phase: 'running',
    });

    const paused = await api.post('/certification/pause');
    expect(apiCertificationResponseSchema.parse(paused.body).process.status).toBe('needs_action');
  });

  it('cannot run without a certificate that can sign, and says so', async () => {
    await api.put('/certification/portal-password', { password: PORTAL_PASSWORD });

    const res = await api.post('/certification/start');

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('refuses an empty portal password', async () => {
    expect((await api.put('/certification/portal-password', { password: '' })).status).toBe(400);
  });

  it('is reported in the partner’s customer list, with the certificate, without a call per customer', async () => {
    await api.post('/certificate', certificateBody());
    await api.put('/certification/portal-password', { password: PORTAL_PASSWORD });

    const listed = partnerOrganizationListResponseSchema.parse(
      (
        await request(app)
          .get('/v1/partner/organizations')
          .set('Authorization', `Bearer ${partnerKey}`)
      ).body,
    );

    expect(listed.organizations).toHaveLength(1);
    expect(listed.organizations[0]).toMatchObject({
      certificate: 'valid',
      process: { status: 'needs_action', phase: 'idle' },
    });
  });

  it('is of the customer the header names, never of the partner’s own Organization', async () => {
    await api.put('/certification/portal-password', { password: PORTAL_PASSWORD });

    const own = await request(app)
      .get('/v1/certification')
      .set('Authorization', `Bearer ${partnerKey}`);

    expect(apiCertificationResponseSchema.parse(own.body).process.status).toBe('not_started');
  });
});
