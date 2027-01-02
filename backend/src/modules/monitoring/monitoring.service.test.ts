import request from 'supertest';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adminHeaders,
  browserHeaders,
  buildTestApp,
  TEST_ADMIN_ORIGIN,
  TEST_APP_ORIGIN,
  TEST_MARKETING_ORIGIN,
  TEST_OPERATIONS_INBOX,
  TestOutbox,
} from '../../../test/app';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { createOperator, createOrganization, createUser, PASSWORD } from '../../../test/fixtures';
import { sessionCookie, sessionTokenFrom } from '../../../test/session';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { Sequence } from '../sequences/sequence.model';
import { createSequences } from '../sequences/sequences.service';
import { OperationalAlertRecord } from './monitoring.model';
import { createMonitoring } from './monitoring.service';
import { createRequestMetrics } from './requestMetrics';
import { userActor } from '../../lib/actor';

useTestDatabase();

const logger = pino({ level: 'silent' });
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DGII_URL = 'https://ecf.dgii.gov.do/testecf/autenticacion/api/autenticacion/semilla';

let now: Date;
let outbox: TestOutbox;
let dgiiUp: boolean;
const fakeFetch = ((url: string | URL) =>
  String(url) === DGII_URL && !dgiiUp
    ? Promise.reject(new TypeError('fetch failed'))
    : Promise.resolve(new Response('', { status: 200 }))) as typeof fetch;

let metrics: ReturnType<typeof createRequestMetrics>;
let monitoring: ReturnType<typeof createMonitoring>;

beforeEach(() => {
  now = new Date('2026-10-22T12:00:00Z');
  dgiiUp = true;
  outbox = new TestOutbox();
  metrics = createRequestMetrics(() => now);
  monitoring = createMonitoring({
    origins: {
      APP_ORIGIN: TEST_APP_ORIGIN,
      ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
      MARKETING_ORIGIN: TEST_MARKETING_ORIGIN,
      DGII_ENVIRONMENT: 'testecf',
    },
    metrics,
    emailSender: outbox,
    alertRecipient: TEST_OPERATIONS_INBOX,
    logger,
    now: () => now,
    fetch: fakeFetch,
  });
});

const subjects = () => outbox.messages.map((message) => message.subject);

async function runProbes(times: number) {
  for (let i = 0; i < times; i += 1) {
    await monitoring.runProbes();
    now = new Date(now.getTime() + MINUTE);
  }
}

describe('operations alerts reach the operators', () => {
  it('a DGII outage alerts them once it lasts, and again when DGII is back', async () => {
    await runProbes(2);
    expect(outbox.messages).toEqual([]);

    dgiiUp = false;
    await runProbes(3);
    expect(outbox.messages).toEqual([
      expect.objectContaining({
        to: TEST_OPERATIONS_INBOX,
        subject: '[BillingSoft aviso] La DGII no responde',
      }),
    ]);

    // Still down: no more e-mails.
    await runProbes(5);
    expect(outbox.messages).toHaveLength(1);

    dgiiUp = true;
    await runProbes(1);
    expect(subjects()).toEqual([
      '[BillingSoft aviso] La DGII no responde',
      '[BillingSoft resuelto] La DGII no responde',
    ]);
  });

  it('a customer’s near-exhausted sequence is listed, not e-mailed, until a new range resolves it', async () => {
    const organizationId = await createOrganization('131000001', 'Alfa SRL', { ambiente: 'ecf' });
    const sequences = createSequences({ logger, now: () => now });
    await runWithTenant(organizationId, async () => {
      await sequences.record({ documentType: '32', rangeStart: 1, rangeEnd: 1_000 });
      await Sequence.updateOne({}, { $inc: { next: 950 } });
    });

    await monitoring.runFleetChecks();

    expect((await monitoring.snapshot()).alerts).toMatchObject([
      {
        source: 'sequences',
        severity: 'warning',
        title: 'Quedan pocos números e-NCF de tipo 32 para Alfa SRL',
      },
    ]);

    await runWithTenant(organizationId, () =>
      sequences.record({ documentType: '32', rangeStart: 1_001, rangeEnd: 2_000 }),
    );
    await monitoring.runFleetChecks();
    // Gone from both lists: the resolved one is for the platform's own problems.
    expect(await monitoring.snapshot()).toMatchObject({ alerts: [], resolved: [] });
    expect(outbox.messages).toEqual([]);
  });

  it('a customer’s soon-to-expire certificate is listed, not e-mailed', async () => {
    const organizationId = await createOrganization('131000001', 'Alfa SRL', { ambiente: 'ecf' });
    const custody = createCertificateCustody({
      dataKeys: new LocalDataKeys(),
      logger,
      now: () => now,
    });
    const uploadedBy = await createUser('admin@alfa.example');
    const { validTo } = await runWithTenant(organizationId, () =>
      custody.upload({
        p12: createTestP12().p12,
        password: TEST_P12_PASSWORD,
        uploadedBy: userActor(uploadedBy),
      }),
    );
    now = new Date(validTo.getTime() - 20 * DAY);

    await monitoring.runFleetChecks();

    expect((await monitoring.snapshot()).alerts).toMatchObject([
      { source: 'certificates', title: 'El certificado de Alfa SRL vence en 20 días' },
    ]);
    expect(outbox.messages).toEqual([]);
  });

  it('a surge of server errors alerts them', async () => {
    for (let i = 0; i < 40; i += 1) metrics.record(i < 4 ? 500 : 200, 40);

    await monitoring.runProbes();

    expect(subjects()).toEqual(['[BillingSoft CRÍTICO] La API responde con muchos errores']);
  });

  it('a check that cannot run leaves its alerts open instead of resolving them', async () => {
    const organizationId = await createOrganization('131000001', 'Alfa SRL', { ambiente: 'ecf' });
    const sequences = createSequences({ logger, now: () => now });
    await runWithTenant(organizationId, async () => {
      await sequences.record({ documentType: '32', rangeStart: 1, rangeEnd: 10 });
      await Sequence.updateOne({}, { $inc: { next: 10 } });
    });
    await monitoring.runFleetChecks();
    expect(await OperationalAlertRecord.countDocuments({ status: 'open' })).toBe(1);

    const failing = vi.spyOn(Sequence, 'find').mockImplementation(() => {
      throw new Error('database unavailable');
    });
    await monitoring.runFleetChecks();
    failing.mockRestore();

    expect(await OperationalAlertRecord.countDocuments({ status: 'open' })).toBe(1);
  });
});

describe('GET /api/platform/monitoring', () => {
  it('shows an operator the open alerts, critical first, the services, the month and the traffic', async () => {
    const { app } = buildTestApp();
    await OperationalAlertRecord.create([
      {
        key: 'a',
        source: 'dgii',
        severity: 'warning',
        title: 'Aviso',
        detail: 'd',
        openedAt: new Date('2026-10-06T11:00:00Z'),
      },
      {
        key: 'b',
        source: 'api',
        severity: 'critical',
        title: 'Crítica',
        detail: 'd',
        openedAt: new Date('2026-10-06T11:30:00Z'),
      },
      {
        key: 'c',
        source: 'sla',
        severity: 'warning',
        title: 'Resuelta',
        detail: 'd',
        status: 'resolved',
        openedAt: new Date('2026-10-05T11:00:00Z'),
        resolvedAt: new Date('2026-10-06T10:00:00Z'),
      },
      {
        key: 'd',
        source: 'sla',
        severity: 'warning',
        title: 'Resuelta hace mucho',
        detail: 'd',
        status: 'resolved',
        openedAt: new Date('2026-09-01T11:00:00Z'),
        resolvedAt: new Date('2026-09-02T10:00:00Z'),
      },
    ]);
    await createOperator('ops@billingsoft.net');
    const login = await request(app)
      .post('/api/platform/auth/login')
      .set(adminHeaders)
      .send({ email: 'ops@billingsoft.net', password: PASSWORD });
    const token = sessionTokenFrom(login)!;

    const res = await request(app)
      .get('/api/platform/monitoring')
      .set(adminHeaders)
      .set('Cookie', sessionCookie(token));

    expect(res.status).toBe(200);
    const body = res.body as {
      alerts: { key: string }[];
      resolved: { key: string }[];
      sla: { month: string };
      traffic: { requests: number };
      services: unknown[];
    };
    expect(body.alerts.map((alert) => alert.key)).toEqual(['b', 'a']);
    expect(body.resolved.map((alert) => alert.key)).toEqual(['c']);
    expect(body.sla.month).toBe('2026-10');
    // The operator's login is the one request served so far.
    expect(body.traffic.requests).toBe(1);
    expect(body.services).toEqual([]);
  });

  it('refuses a request without an operator session', async () => {
    const { app } = buildTestApp();

    expect((await request(app).get('/api/platform/monitoring').set(adminHeaders)).status).toBe(401);
    expect((await request(app).get('/api/platform/monitoring').set(browserHeaders)).status).toBe(
      401,
    );
  });
});
