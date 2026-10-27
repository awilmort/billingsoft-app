import {
  CONTINGENCY_LEGEND,
  contingencyListResponseSchema,
  contingencyResponseSchema,
  dashboardSchema,
  documentResponseSchema,
  issueDocumentResponseSchema,
  platformContingencyListResponseSchema,
  apiErrorBodySchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { pino } from 'pino';
import request from 'supertest';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHeaders, type TestClock } from '../../../test/app';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import type { FakeDgii } from '../../../test/fakeDgii';
import { createOperator, PASSWORD } from '../../../test/fixtures';
import { pdfPages } from '../../../test/pdfText';
import { sessionCookie, sessionTokenFrom } from '../../../test/session';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { createDgiiClient } from '../dgii/dgiiClient';
import { createDgiiSessions } from '../dgii/sessions';
import { createTransmission } from '../transmission/transmission.service';
import { ContingencyPeriod } from './contingency.model';
import { contingencyDeadline, createContingencies } from './contingency.service';

useTestDatabase();

const HOUR = 60 * 60 * 1000;
const logger = pino({ level: 'silent' });

let context: BillingTestApp;
let app: Express;
let clock: TestClock;
let dgii: FakeDgii;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let customerId: string;
let retryDue: () => Promise<void>;

beforeEach(async () => {
  context = billingTestApp();
  ({ app, clock, dgii } = context);
  ({ organizationId, admin, customerId } = await billingOrganization(context, '131000001'));
  const custody = createCertificateCustody({ dataKeys: context.dataKeys, logger, now: clock.now });
  const sessions = createDgiiSessions({
    environment: 'testecf',
    custody,
    now: clock.now,
    fetch: dgii.fetch,
  });
  const client = createDgiiClient({ environment: 'testecf', sessions, fetch: dgii.fetch });
  const transmission = createTransmission({
    environment: 'testecf',
    client,
    logger,
    now: clock.now,
  });
  const service = createContingencies({ transmission, logger, now: clock.now });
  retryDue = () => service.retryDue();
});

const invoice = {
  type: '31',
  incomeType: '01',
  payment: { type: 'cash' },
  lines: [
    { name: 'Suscripción', kind: 'service', quantity: '1', unitPrice: '2500', tax: 'itbis18' },
  ],
};
/** Issues a document while DGII is unreachable. */
async function issueOffline() {
  dgii.failNext = new TypeError('fetch failed');
  const res = await admin.post('/invoices', { ...invoice, customerId });
  return issueDocumentResponseSchema.parse(res.body).document;
}
const contingencies = async (as = admin) =>
  contingencyListResponseSchema.parse((await as.get('/contingencies')).body).contingencies;
const detail = async (id: string) =>
  documentResponseSchema.parse((await admin.get(`/documents/${id}`)).body).document;

describe('offline signing', () => {
  it('flags a document issued while DGII is unreachable, and prints the legend', async () => {
    const document = await issueOffline();

    expect(document).toMatchObject({ status: 'signed', contingency: true });
    expect(await contingencies()).toMatchObject([
      { kind: 'offline_signing', status: 'active', pendingDocuments: 1 },
    ]);
    const pdf = await admin.get(`/documents/${document.id}/pdf`).buffer(true);
    expect((await pdfPages(pdf.body as Buffer)).join('\n')).toContain(CONTINGENCY_LEGEND);
    // A document issued normally carries neither.
    const normal = issueDocumentResponseSchema.parse(
      (await admin.post('/invoices', { ...invoice, customerId })).body,
    ).document;
    expect(normal.contingency).toBeUndefined();
  });

  it('sends it once DGII is back, within the 72 hours that start then, and closes', async () => {
    const first = await issueOffline();
    clock.advance(2 * HOUR);
    const second = await issueOffline();
    expect(await runWithTenant(organizationId, () => ContingencyPeriod.countDocuments())).toBe(1);

    // Still unreachable: nothing is sent and the period stays open.
    dgii.failNext = new TypeError('fetch failed');
    await retryDue();
    expect((await detail(first.id)).status).toBe('signed');
    expect((await contingencies())[0]).toMatchObject({ status: 'active', pendingDocuments: 2 });

    clock.advance(HOUR);
    const restoredAt = clock.now();
    await retryDue();

    for (const { id } of [first, second]) expect((await detail(id)).status).toBe('in_process');
    expect((await contingencies())[0]).toMatchObject({
      status: 'closed',
      endedAt: restoredAt.toISOString(),
      pendingDocuments: 0,
    });
    expect(dgii.callsTo('recepcion')).toHaveLength(2);
  });

  it('keeps a document DGII refuses pending, with its 72 hours running out', async () => {
    const document = await issueOffline();
    dgii.refuseNext = { service: 'recepcion', status: 400, body: { mensaje: 'Formato inválido' } };

    await retryDue();

    expect((await detail(document.id)).status).toBe('signed');
    const [period] = await contingencies();
    expect(period).toMatchObject({ status: 'ended', pendingDocuments: 1 });
    expect(period!.deadline).toMatchObject({ kind: 'transmit', overdue: false });
    clock.advance(73 * HOUR);
    expect((await contingencies())[0]!.deadline).toMatchObject({ overdue: true });
  });

  it('is visible on the dashboard and, across organizations, in the platform console', async () => {
    await issueOffline();
    await createOperator('ops@billingsoft.net');
    const login = await request(app)
      .post('/api/platform/auth/login')
      .set(adminHeaders)
      .send({ email: 'ops@billingsoft.net', password: PASSWORD });

    const board = dashboardSchema.parse((await admin.get('/dashboard')).body);
    const platform = platformContingencyListResponseSchema.parse(
      (
        await request(app)
          .get('/api/platform/contingencies')
          .set(adminHeaders)
          .set('Cookie', sessionCookie(sessionTokenFrom(login)!))
      ).body,
    );

    expect(board.contingencies).toMatchObject([{ kind: 'offline_signing', status: 'active' }]);
    expect(platform.contingencies).toMatchObject([{ rnc: '131000001', status: 'active' }]);
  });
});

describe('notified contingency', () => {
  const declaration = {
    startedOn: '2026-10-20',
    reason: 'Falla del servicio eléctrico',
    dgiiReference: 'NOT-2026-001',
  };

  it('runs the 15-day and 30-day clocks, audited, one ongoing at a time', async () => {
    const started = contingencyResponseSchema.parse(
      (await admin.post('/contingencies', declaration)).body,
    );
    const { id } = started.contingency;
    // 20 Oct plus 15 calendar days, the first included: through 3 Nov, end of day in Santo Domingo.
    expect(started.contingency).toMatchObject({
      status: 'active',
      deadline: { kind: 'end', at: '2026-11-04T03:59:59.999Z', overdue: false },
    });
    expect((await admin.post('/contingencies', declaration)).status).toBe(409);
    expect((await admin.post(`/contingencies/${id}/regularize`, {})).status).toBe(409);

    clock.advance(24 * HOUR);
    const ended = contingencyResponseSchema.parse(
      (await admin.post(`/contingencies/${id}/end`, {})).body,
    );
    // Ended 23 Oct: regularize within 30 days, through 22 Nov.
    expect(ended.contingency).toMatchObject({
      status: 'ended',
      deadline: { kind: 'regularize', at: '2026-11-23T03:59:59.999Z', overdue: false },
    });
    expect((await admin.post(`/contingencies/${id}/end`, {})).status).toBe(409);

    const closed = contingencyResponseSchema.parse(
      (await admin.post(`/contingencies/${id}/regularize`, {})).body,
    );
    expect(closed.contingency).toMatchObject({ status: 'closed' });
    expect(closed.contingency.deadline).toBeUndefined();
    expect(
      (await runWithTenant(organizationId, () => AuditEvent.find().sort({ _id: 1 }).lean())).map(
        (event) => event.action,
      ),
    ).toEqual(['contingency.started', 'contingency.ended', 'contingency.regularized']);
    // Closed: a new one may start.
    expect((await admin.post('/contingencies', declaration)).status).toBe(201);
  });

  it('flags a contingency that outlasted its 15 days', async () => {
    await admin.post('/contingencies', declaration);

    clock.advance(15 * 24 * HOUR);

    // Past every session's idle limit: signed in again.
    const later = await dashboardUser(app, organizationId, ['billing.access']);
    expect((await contingencies(later))[0]!.deadline).toMatchObject({ kind: 'end', overdue: true });
  });

  it('refuses a start in the future and anyone without billing.contingency.manage', async () => {
    const future = await admin.post('/contingencies', { ...declaration, startedOn: '2026-10-23' });
    expect(apiErrorBodySchema.parse(future.body).error.fields).toHaveProperty('startedOn');
    const worker = await dashboardUser(app, organizationId, ['billing.invoices.manage']);
    expect((await worker.get('/contingencies')).status).toBe(403);
    expect((await worker.post('/contingencies', declaration)).status).toBe(403);
  });

  it('never shows or changes another organization’s contingency: 404, as if unknown', async () => {
    const { id } = contingencyResponseSchema.parse(
      (await admin.post('/contingencies', declaration)).body,
    ).contingency;
    const other = (await billingOrganization(context, '131000002')).admin;

    expect(await contingencies(other)).toEqual([]);
    expect((await other.post(`/contingencies/${id}/end`, {})).status).toBe(404);
  });
});

describe('contingencyDeadline', () => {
  const at = new Date('2026-10-22T12:00:00Z');
  const base = {
    startedAt: new Date('2026-10-20T04:00:00Z'),
    endedAt: new Date('2026-10-21T04:00:00Z'),
  };

  it('has none while offline signing is ongoing, or once everything was sent', () => {
    expect(
      contingencyDeadline({ ...base, kind: 'offline_signing', status: 'active' }, 3, at),
    ).toBeUndefined();
    expect(
      contingencyDeadline({ ...base, kind: 'offline_signing', status: 'ended' }, 0, at),
    ).toBeUndefined();
    expect(
      contingencyDeadline({ ...base, kind: 'notified', status: 'closed' }, 0, at),
    ).toBeUndefined();
  });

  it('gives restored offline signing 72 hours from DGII being reachable again', () => {
    expect(
      contingencyDeadline({ ...base, kind: 'offline_signing', status: 'ended' }, 1, at),
    ).toEqual({
      kind: 'transmit',
      at: '2026-10-24T04:00:00.000Z',
      overdue: false,
    });
  });
});
