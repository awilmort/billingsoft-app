import {
  createdApiKeyResponseSchema,
  documentResponseSchema,
  receivedDocumentListResponseSchema,
  receivedDocumentResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestClock } from '../../../test/app';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { FakeDgii } from '../../../test/fakeDgii';
import { FakePeer, fetchByHost, PEER_HOST } from '../../../test/fakePeer';
import { createIssuer } from '../../../test/fixtures';
import { draftFor, issuingServices, recordRanges } from '../../../test/issuing';
import { pdfPages } from '../../../test/pdfText';
import { OUTSIDE_ISSUER, signedAcecf, signedEcfFrom } from '../../../test/peers';
import { runWithTenant } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { DirectoryEntry } from '../directory/directoryEntry.model';
import { Organization } from '../organizations/organization.model';
import { ApprovalDelivery } from './approvalDelivery.model';
import { RECEIVED_PAGE_SIZE } from './received.routes';
import { ReceivedDocument } from './receivedDocument.model';

useTestDatabase();

const BUYER_RNC = '101000001';

let app: Express;
let clock: TestClock;
let dgii: FakeDgii;
let peer: FakePeer;
let custody: CertificateCustody;
let organizationId: Types.ObjectId;

beforeEach(async () => {
  dgii = new FakeDgii();
  peer = new FakePeer();
  let dataKeys;
  ({ app, clock, dataKeys } = buildTestApp({
    fetch: fetchByHost({ 'ecf.dgii.gov.do': dgii.fetch, [PEER_HOST]: peer.fetch }),
  }));
  custody = createCertificateCustody({
    dataKeys,
    logger: pino({ level: 'silent' }),
    now: clock.now,
  });
  ({ organizationId } = await createIssuer(custody, dgii, BUYER_RNC));
  await DirectoryEntry.create({
    environment: 'testecf',
    rnc: OUTSIDE_ISSUER.rnc,
    name: 'Suplidora Externa, S.R.L.',
    approvalUrl: `https://${PEER_HOST}`,
    refreshedAt: clock.now(),
  });
});

/** Sends an e-CF to the Organization's peer receiver, as its issuer's system would. */
async function receive(encf = 'E310000000042', buyerRnc = BUYER_RNC) {
  const xml = await signedEcfFrom(buyerRnc, { encf });
  const res = await request(app)
    .post('/fe/recepcion/api/ecf')
    .attach('xml', Buffer.from(xml), { filename: 'ecf.xml', contentType: 'text/xml' });
  expect(res.status).toBe(200);
  return { xml, arecf: res.text };
}

const VIEW = ['billing.received.view'];
const DECIDE = ['billing.received.view', 'billing.received.decide'];

const list = async (user: DashboardUser, query = '') => {
  const res = await user.get(`/received${query}`);
  expect(res.status).toBe(200);
  return receivedDocumentListResponseSchema.parse(res.body);
};

const idOf = async (user: DashboardUser, encf = 'E310000000042') =>
  (await list(user, `?q=${encf}`)).documents[0]!.id;

describe('a fresh start in production', () => {
  const setEnvironment = (ambiente: string) =>
    Organization.updateOne({ _id: organizationId }, { ambiente });

  it('keeps the documents received while being certified out of sight once in production', async () => {
    await setEnvironment('certecf');
    await receive('E310000000001');
    const user = await dashboardUser(app, organizationId, DECIDE);
    const testId = await idOf(user, 'E310000000001');
    expect((await list(user)).total).toBe(1);

    await setEnvironment('ecf');
    await receive('E310000000002');

    // Only the one received in production is listed, counted and reachable.
    expect((await list(user)).documents.map((document) => document.encf)).toEqual([
      'E310000000002',
    ]);
    expect((await user.get(`/received/${testId}`)).status).toBe(404);
    expect((await user.get(`/received/${testId}/xml`)).status).toBe(404);
    expect((await user.post(`/received/${testId}/decision`, { decision: 'approved' })).status).toBe(
      404,
    );
    // Nothing is deleted: the certification keeps its records.
    expect(await runWithTenant(organizationId, () => ReceivedDocument.countDocuments())).toBe(2);
    const dashboard = await user.get('/dashboard');
    expect((dashboard.body as { approvals: { awaiting: number } }).approvals.awaiting).toBe(1);
  });

  it('shows everything while it is being certified', async () => {
    await setEnvironment('testecf');
    await receive('E310000000001');
    await setEnvironment('certecf');
    await receive('E310000000002');
    const user = await dashboardUser(app, organizationId, VIEW);

    expect((await list(user)).total).toBe(2);
  });
});

describe('GET /api/received', () => {
  it('lists the documents received, newest first', async () => {
    await receive('E310000000001');
    clock.advance(1000);
    await receive('E310000000002');
    const user = await dashboardUser(app, organizationId, VIEW);

    const { documents, total, page, pageSize } = await list(user);

    expect({ total, page, pageSize }).toEqual({ total: 2, page: 1, pageSize: RECEIVED_PAGE_SIZE });
    expect(documents.map((document) => document.encf)).toEqual(['E310000000002', 'E310000000001']);
    expect(documents[0]).toEqual({
      id: expect.any(String) as string,
      type: '31',
      encf: 'E310000000002',
      issuerRnc: OUTSIDE_ISSUER.rnc,
      issuerName: 'Suplidora Externa, S.R.L.',
      issuedOn: '2026-10-22',
      total: '2950.00',
      receivedAt: clock.now().toISOString(),
      decision: null,
    });
  });

  it('filters by decision and searches by issuer or e-NCF', async () => {
    await receive('E310000000001');
    await receive('E310000000002');
    await receive('E310000000003');
    const user = await dashboardUser(app, organizationId, DECIDE);
    await user.post(`/received/${await idOf(user, 'E310000000001')}/decision`, {
      decision: 'approved',
    });
    await user.post(`/received/${await idOf(user, 'E310000000002')}/decision`, {
      decision: 'rejected',
      reason: 'No solicitado',
    });

    const encfs = async (query: string) =>
      (await list(user, query)).documents.map((document) => document.encf).sort();

    expect(await encfs('?filter=undecided')).toEqual(['E310000000003']);
    expect(await encfs('?filter=approved')).toEqual(['E310000000001']);
    expect(await encfs('?filter=rejected')).toEqual(['E310000000002']);
    expect(await encfs('?filter=nonsense')).toHaveLength(3);
    expect(await encfs('?q=suplidora')).toHaveLength(3);
    expect(await encfs(`?q=${OUTSIDE_ISSUER.rnc}`)).toHaveLength(3);
    expect(await encfs('?q=0000000003')).toEqual(['E310000000003']);
    expect(await encfs('?q=otro')).toEqual([]);
    expect(await encfs('?q=.*')).toEqual([]);
    expect(await encfs('?filter=undecided&q=0000000001')).toEqual([]);
  });

  it('pages the inbox', async () => {
    for (let n = 1; n <= RECEIVED_PAGE_SIZE + 1; n++) {
      await receive(`E31${String(n).padStart(10, '0')}`);
      clock.advance(1000);
    }
    const user = await dashboardUser(app, organizationId, VIEW);

    const second = await list(user, '?page=2');

    expect(second.total).toBe(RECEIVED_PAGE_SIZE + 1);
    expect(second.documents.map((document) => document.encf)).toEqual(['E310000000001']);
  });

  it("lists only the active Organization's documents", async () => {
    await receive();
    const { organizationId: other } = await createIssuer(custody, dgii, '101000002');
    await receive('E310000000099', '101000002');

    const mine = await list(await dashboardUser(app, organizationId, VIEW));
    const theirs = await list(await dashboardUser(app, other, VIEW));

    expect(mine.documents.map((document) => document.encf)).toEqual(['E310000000042']);
    expect(theirs.documents.map((document) => document.encf)).toEqual(['E310000000099']);
  });

  it('is refused without billing.received.view', async () => {
    const user = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    expect((await user.get('/received')).status).toBe(403);
  });
});

describe('GET /api/received/:id and its files', () => {
  it('answers a document, its XML, its acknowledgment and its printed representation', async () => {
    const { xml, arecf } = await receive();
    const user = await dashboardUser(app, organizationId, VIEW);
    const id = await idOf(user);

    const detail = receivedDocumentResponseSchema.parse((await user.get(`/received/${id}`)).body);
    expect(detail.document).toMatchObject({
      id,
      encf: 'E310000000042',
      itbisTotal: '450.00',
      fileName: `${OUTSIDE_ISSUER.rnc}E310000000042.xml`,
      approval: null,
      deliveries: [],
    });
    expect(detail.document.securityCode).toHaveLength(6);

    const xmlRes = await user.get(`/received/${id}/xml`);
    expect(xmlRes.text).toBe(xml);
    expect(xmlRes.headers['content-disposition']).toBe(
      `attachment; filename="${OUTSIDE_ISSUER.rnc}E310000000042.xml"`,
    );
    expect(xmlRes.headers['cache-control']).toBe('private, no-store');

    const ackRes = await user.get(`/received/${id}/acknowledgment`);
    expect(ackRes.text).toBe(arecf);

    const pdfRes = await user
      .get(`/received/${id}/pdf`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.type).toBe('application/pdf');
    const [page] = await pdfPages(pdfRes.body as Buffer);
    expect(page).toContain('Suplidora Externa, S.R.L.');
    expect(page).toContain('E310000000042');
  });

  it("answers 404 for another Organization's document, as for an unknown or malformed id", async () => {
    await receive();
    const id = await idOf(await dashboardUser(app, organizationId, VIEW));
    const { organizationId: other } = await createIssuer(custody, dgii, '101000002');
    const outsider = await dashboardUser(app, other, DECIDE);

    for (const path of [
      `/received/${id}`,
      `/received/${id}/xml`,
      `/received/${id}/pdf`,
      `/received/${id}/acknowledgment`,
      '/received/0123456789abcdef01234567',
      '/received/nope',
    ]) {
      expect((await outsider.get(path)).status, path).toBe(404);
    }
    expect((await outsider.post(`/received/${id}/decision`, { decision: 'approved' })).status).toBe(
      404,
    );
  });
});

describe('POST /api/received/:id/decision', () => {
  it('approves, answering the document with its decision and both deliveries', async () => {
    await receive();
    const user = await dashboardUser(app, organizationId, DECIDE);
    const id = await idOf(user);

    const res = await user.post(`/received/${id}/decision`, { decision: 'approved' });

    expect(res.status).toBe(201);
    const { document } = receivedDocumentResponseSchema.parse(res.body);
    expect(document.decision).toBe('approved');
    expect(document.approval).toEqual({
      decision: 'approved',
      decidedAt: clock.now().toISOString(),
      decidedBy: 'Ana',
    });
    expect(document.deliveries).toEqual([
      expect.objectContaining({ target: 'dgii', status: 'delivered', attempts: 1 }),
      expect.objectContaining({ target: 'issuer', status: 'delivered', attempts: 1 }),
    ]);
    expect(dgii.callsTo('aprobacioncomercial')).toHaveLength(1);
    expect(peer.approvalsReceived()).toHaveLength(1);
  });

  it('rejects with a reason, and refuses a rejection without one', async () => {
    await receive();
    const user = await dashboardUser(app, organizationId, DECIDE);
    const id = await idOf(user);

    const missing = await user.post(`/received/${id}/decision`, { decision: 'rejected' });
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({
      error: { fields: { reason: expect.any(String) as string } },
    });

    const res = await user.post(`/received/${id}/decision`, {
      decision: 'rejected',
      reason: 'Precio distinto al cotizado',
    });
    expect(res.status).toBe(201);
    expect(receivedDocumentResponseSchema.parse(res.body).document.approval).toMatchObject({
      decision: 'rejected',
      reason: 'Precio distinto al cotizado',
    });
  });

  it('refuses a second decision with 409', async () => {
    await receive();
    const user = await dashboardUser(app, organizationId, DECIDE);
    const id = await idOf(user);
    await user.post(`/received/${id}/decision`, { decision: 'approved' });

    const res = await user.post(`/received/${id}/decision`, {
      decision: 'rejected',
      reason: 'x',
    });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      error: { message: 'Este documento ya fue aprobado o rechazado.' },
    });
  });

  it('is refused to a role that can only view', async () => {
    await receive();
    const user = await dashboardUser(app, organizationId, VIEW);

    const res = await user.post(`/received/${await idOf(user)}/decision`, { decision: 'approved' });

    expect(res.status).toBe(403);
    expect(dgii.callsTo('aprobacioncomercial')).toEqual([]);
  });
});

describe('POST /api/received/:id/deliveries/:target/retry', () => {
  it('retries a failed delivery, and refuses one that has not failed', async () => {
    await receive();
    const user = await dashboardUser(app, organizationId, DECIDE);
    const id = await idOf(user);
    peer.approvalStatuses.push(...Array.from({ length: 300 }, () => 503));
    await user.post(`/received/${id}/decision`, { decision: 'approved' });

    expect((await user.post(`/received/${id}/deliveries/issuer/retry`)).status).toBe(409);

    await runWithTenant(organizationId, () =>
      ApprovalDelivery.updateOne({ target: 'issuer' }, { $set: { status: 'failed' } }),
    );
    peer.approvalStatuses.length = 0;

    const res = await user.post(`/received/${id}/deliveries/issuer/retry`);

    expect(res.status).toBe(200);
    const issuer = receivedDocumentResponseSchema
      .parse(res.body)
      .document.deliveries.find((delivery) => delivery.target === 'issuer');
    expect(issuer).toMatchObject({ status: 'delivered' });
    expect((await user.post(`/received/${id}/deliveries/nobody/retry`)).status).toBe(404);
  });
});

describe("an issued document's buyer approval", () => {
  it('appears on the document once its buyer sends it', async () => {
    const issuerRnc = '131000001';
    const { organizationId: issuerOrg } = await createIssuer(custody, dgii, issuerRnc);
    const { sequences, issuing } = issuingServices(custody, pino({ level: 'silent' }), clock.now);
    await recordRanges(sequences, issuerOrg);
    const issued = await runWithTenant(issuerOrg, () =>
      issuing.issue({ draft: draftFor(issuerRnc, '31'), actor: 'system:test' }),
    );
    const user = await dashboardUser(app, issuerOrg, ['billing.invoices.view']);
    const before = documentResponseSchema.parse(
      (await user.get(`/documents/${String(issued._id)}`)).body,
    );
    expect(before.document.buyerApproval).toBeUndefined();

    const acecf = await signedAcecf({
      issuerRnc,
      encf: issued.encf,
      issuedOn: '2026-10-22',
      total: '2950.00',
      buyerRnc: '101000002',
      decision: 'rejected',
      reason: 'Factura duplicada',
      at: new Date('2026-10-23T13:00:00Z'),
    });
    await request(app)
      .post('/fe/aprobacioncomercial/api/ecf')
      .attach('xml', Buffer.from(acecf), { filename: 'a.xml', contentType: 'text/xml' })
      .expect(200);

    const after = documentResponseSchema.parse(
      (await user.get(`/documents/${String(issued._id)}`)).body,
    );
    expect(after.document.buyerApproval).toEqual({
      decision: 'rejected',
      reason: 'Factura duplicada',
      decidedAt: '23-10-2026 09:00:00',
      receivedAt: clock.now().toISOString(),
    });
  });
});

describe('/v1/received, through the public API', () => {
  /** An API key of `organization`, as its integrator would hold. */
  async function keyOf(organization: Types.ObjectId) {
    const admin = await dashboardUser(app, organization, ['billing.api.manage']);
    const issued = createdApiKeyResponseSchema.parse(
      (await admin.post('/api-keys', { name: 'Pilloto' })).body,
    );
    const as = (req: request.Test) => req.set('Authorization', `Bearer ${issued.key}`);
    return {
      id: issued.apiKey.id,
      get: (path: string) => as(request(app).get(`/v1/received${path}`)),
      post: (path: string, body: object = {}) =>
        as(request(app).post(`/v1/received${path}`)).send(body),
    };
  }

  it('lists, reads and downloads what other issuers sent', async () => {
    const { xml } = await receive('E310000000001');
    await receive('E310000000002');
    const api = await keyOf(organizationId);

    const listed = receivedDocumentListResponseSchema.parse((await api.get('?q=0000001')).body);
    expect(listed.documents.map((d) => d.encf)).toEqual(['E310000000001']);
    const id = listed.documents[0]!.id;
    expect(
      receivedDocumentResponseSchema.parse((await api.get(`/${id}`)).body).document,
    ).toMatchObject({
      encf: 'E310000000001',
      approval: null,
    });
    expect((await api.get(`/${id}/xml`)).text).toBe(xml);
    expect((await api.get(`/${id}/acknowledgment`)).status).toBe(200);
  });

  it('decides once, attributed to the key, and sends the approval where it belongs', async () => {
    await receive();
    const api = await keyOf(organizationId);
    const id = receivedDocumentListResponseSchema.parse((await api.get('')).body).documents[0]!.id;

    const missing = await api.post(`/${id}/decision`, { decision: 'rejected' });
    const res = await api.post(`/${id}/decision`, { decision: 'approved' });
    const again = await api.post(`/${id}/decision`, { decision: 'rejected', reason: 'x' });

    expect(missing.status).toBe(400);
    expect(res.status).toBe(201);
    const { document } = receivedDocumentResponseSchema.parse(res.body);
    expect(document.approval).toMatchObject({ decision: 'approved', decidedBy: 'API: Pilloto' });
    expect(document.deliveries.map((d) => [d.target, d.status])).toEqual([
      ['dgii', 'delivered'],
      ['issuer', 'delivered'],
    ]);
    expect(again.status).toBe(409);
    const stored = await runWithTenant(organizationId, () => ReceivedDocument.findById(id).lean());
    expect(String(stored!.approval!.apiClientId)).toBe(api.id);
    expect(stored!.approval!.decidedBy).toBeUndefined();
    const signed = await runWithTenant(organizationId, () => SigningEvent.find().lean());
    expect(signed.map((event) => event.actor)).toContain(`apiClient:${api.id}`);
  });

  it('retries only a delivery that failed, and never reaches another Organization’s documents', async () => {
    await receive();
    const api = await keyOf(organizationId);
    const id = receivedDocumentListResponseSchema.parse((await api.get('')).body).documents[0]!.id;
    await api.post(`/${id}/decision`, { decision: 'approved' });
    const { organizationId: other } = await createIssuer(custody, dgii, '101000002');
    const outsider = await keyOf(other);

    expect((await api.post(`/${id}/deliveries/issuer/retry`)).status).toBe(409);
    expect((await api.post(`/${id}/deliveries/nobody/retry`)).status).toBe(404);
    expect((await outsider.get(`/${id}`)).status).toBe(404);
    expect((await outsider.post(`/${id}/decision`, { decision: 'approved' })).status).toBe(404);
  });
});
