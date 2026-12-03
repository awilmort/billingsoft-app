import { createHash } from 'node:crypto';
import {
  certificateListResponseSchema,
  certificateResponseSchema,
  signingEventListResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import mongoose, { type Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders, buildTestApp, type TestClock } from '../../../test/app';
import { createTestP12, TEST_P12_PASSWORD, type TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import type { LocalDataKeys } from '../../../test/dataKeys';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { AuditEvent } from '../audit/auditEvent.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import { loginToDashboard, sessionCookie } from '../../../test/session';
import { createCertificateCustody, SigningRefusedError } from './certificateCustody';
import { SIGNING_EVENTS_PAGE_SIZE } from './certificates.routes';
import { SigningEvent } from './signingEvent.model';
import { userActor } from '../../lib/actor';

useTestDatabase();

const EMAIL = 'contadora@example.com';

let app: Express;
let clock: TestClock;
let dataKeys: LocalDataKeys;
let userId: Types.ObjectId;

beforeEach(async () => {
  ({ app, clock, dataKeys } = buildTestApp());
  userId = await createUser(EMAIL);
});

/** A user whose only membership, in a new Organization, has a role granting `permissions`. */
async function memberWith(permissions: string[], rnc = '101000001') {
  const organizationId = await createOrganization(rnc);
  await addMembership(userId, organizationId, await createRole(organizationId, 'rol', permissions));
  return organizationId;
}

const uploadCertificate = (
  token: string | undefined,
  body: object = { p12: createTestP12().p12.toString('base64'), password: TEST_P12_PASSWORD },
) => {
  const req = request(app).post('/api/certificates').set(browserHeaders).send(body);
  return token ? req.set('Cookie', sessionCookie(token)) : req;
};

const bodyFor = (fixture: TestP12, password = TEST_P12_PASSWORD) => ({
  p12: fixture.p12.toString('base64'),
  password,
});

const storedCertificates = () =>
  mongoose.connection.db!.collection('certificates').find().toArray();

describe('POST /api/certificates', () => {
  it('audits each upload with who made it and which certificate, never its key', async () => {
    const organizationId = await memberWith(['billing.certificates.manage']);
    const fixture = createTestP12();

    await uploadCertificate(await loginToDashboard(app, EMAIL), bodyFor(fixture));

    const events = await runWithTenant(organizationId, () => AuditEvent.find().lean());
    expect(events).toMatchObject([
      {
        action: 'certificate.uploaded',
        actor: `user:${String(userId)}`,
        details: {
          thumbprintSha256: createHash('sha256').update(fixture.certificateDer).digest('hex'),
          holder: 'BillingSoft Test',
        },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('C=DO');
    expect(JSON.stringify(events)).not.toContain(TEST_P12_PASSWORD);
  });

  it("makes the P12 the Organization's certificate, answering only its public details", async () => {
    const organizationId = await memberWith(['billing.certificates.manage']);
    const fixture = createTestP12();

    const res = await uploadCertificate(await loginToDashboard(app, EMAIL), bodyFor(fixture));

    expect(res.status).toBe(201);
    const { certificate } = certificateResponseSchema.parse(res.body);
    expect(certificate).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{24}$/) as string,
      holder: 'BillingSoft Test',
      issuer: 'BillingSoft Test',
      fingerprint: createHash('sha256').update(fixture.certificateDer).digest('hex').slice(0, 8),
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: '2027-12-31T23:59:59.000Z',
      uploadedAt: expect.any(String) as string,
      uploadedBy: 'Ana',
      state: 'valid',
    });
    expect(Object.keys(res.body as object)).toEqual(['certificate']);
    expect(JSON.stringify(res.body)).not.toContain(TEST_P12_PASSWORD);
    expect(JSON.stringify(res.body)).not.toContain('C=DO');

    const [stored] = await storedCertificates();
    expect(stored).toMatchObject({
      organizationId,
      uploadedBy: userActor(userId),
      status: 'active',
    });
  });

  it('is open to a role with the master permission', async () => {
    await memberWith(['billing.access']);
    expect((await uploadCertificate(await loginToDashboard(app, EMAIL))).status).toBe(201);
  });

  it('is refused to a role without billing.certificates.manage', async () => {
    await memberWith(['billing.invoices.manage', 'billing.users', 'billing.roles']);

    const res = await uploadCertificate(await loginToDashboard(app, EMAIL));

    expect(res.status).toBe(403);
    expect(await storedCertificates()).toEqual([]);
  });

  it("stores the certificate for the session's active Organization only", async () => {
    const orgA = await memberWith(['billing.access'], '101000001');
    const orgB = await memberWith(['billing.access'], '101000002');
    const token = await loginToDashboard(app, EMAIL);
    await request(app)
      .post('/api/auth/active-organization')
      .set(browserHeaders)
      .set('Cookie', sessionCookie(token))
      .send({ organizationId: String(orgB) });

    expect((await uploadCertificate(token)).status).toBe(201);

    const owners = (await storedCertificates()).map((certificate) =>
      String(certificate.organizationId),
    );
    expect(owners).toEqual([String(orgB)]);
    expect(owners).not.toContain(String(orgA));
  });

  it('needs a session and an active Organization', async () => {
    expect((await uploadCertificate(undefined)).status).toBe(401);

    await memberWith(['billing.access'], '101000001');
    await memberWith(['billing.access'], '101000002');
    expect((await uploadCertificate(await loginToDashboard(app, EMAIL))).status).toBe(403);
  });

  describe('answers 400, naming the field, for', () => {
    it.each([
      [
        'a wrong password',
        () => bodyFor(createTestP12(), 'otra clave'),
        { password: 'La contraseña del certificado no es correcta.' },
      ],
      [
        'a file that is not a P12',
        () => ({ p12: Buffer.from('hola').toString('base64'), password: TEST_P12_PASSWORD }),
        { p12: 'El archivo no es un certificado .p12 o .pfx válido.' },
      ],
      [
        'an expired certificate',
        () => bodyFor(createTestP12({ validTo: new Date('2026-10-01T00:00:00Z') })),
        { p12: 'El certificado está vencido.' },
      ],
      [
        'a p12 that is not base64',
        () => ({ p12: 'no es base64!', password: TEST_P12_PASSWORD }),
        { p12: 'El archivo del certificado no es válido.' },
      ],
      [
        'a missing file and password',
        () => ({ p12: '', password: '' }),
        {
          p12: 'Seleccione el archivo del certificado (.p12 o .pfx).',
          password: 'Ingrese la contraseña del certificado.',
        },
      ],
      [
        'a file too large to be a certificate',
        () => ({ p12: 'A'.repeat(65_540), password: TEST_P12_PASSWORD }),
        { p12: 'El archivo es demasiado grande para ser un certificado.' },
      ],
    ])('%s', async (_name, body, fields) => {
      await memberWith(['billing.certificates.manage']);

      const res = await uploadCertificate(await loginToDashboard(app, EMAIL), body());

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: 'Revise los datos ingresados.', fields },
      });
      expect(await storedCertificates()).toEqual([]);
    });
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

const getAs = (token: string | undefined, path: string) => {
  const req = request(app).get(path).set(browserHeaders);
  return token ? req.set('Cookie', sessionCookie(token)) : req;
};

const listCertificates = async (token: string) => {
  const res = await getAs(token, '/api/certificates');
  expect(res.status).toBe(200);
  return certificateListResponseSchema.parse(res.body);
};

describe('GET /api/certificates', () => {
  it('answers no certificate before one is uploaded', async () => {
    await memberWith(['billing.certificates.manage']);

    const token = await loginToDashboard(app, EMAIL);

    expect(await listCertificates(token)).toEqual({ active: null, superseded: [] });
  });

  it('answers the active certificate and, newest first, the ones it replaced', async () => {
    await memberWith(['billing.certificates.manage']);
    const token = await loginToDashboard(app, EMAIL);
    const first = createTestP12({ keyName: 'first' });
    const second = createTestP12({ keyName: 'second' });
    const third = createTestP12({ keyName: 'third' });
    for (const fixture of [first, second]) {
      expect((await uploadCertificate(token, bodyFor(fixture))).status).toBe(201);
      clock.advance(DAY_MS);
    }
    const replacedAt = clock.now().toISOString();
    expect((await uploadCertificate(token, bodyFor(third))).status).toBe(201);

    const res = await getAs(token, '/api/certificates');
    const { active, superseded } = certificateListResponseSchema.parse(res.body);

    const thumbprint = (fixture: TestP12) =>
      createHash('sha256').update(fixture.certificateDer).digest('hex').slice(0, 8);
    expect(active).toMatchObject({
      fingerprint: thumbprint(third),
      uploadedBy: 'Ana',
      state: 'valid',
    });
    expect(active?.supersededAt).toBeUndefined();
    expect(superseded.map((certificate) => certificate.fingerprint)).toEqual([
      thumbprint(second),
      thumbprint(first),
    ]);
    expect(superseded[0]).toMatchObject({ uploadedBy: 'Ana', supersededAt: replacedAt });
    expect(JSON.stringify(res.body)).not.toMatch(/privateKey|ciphertext|wrappedDataKey/);
  });

  it('reports a certificate expiring within 30 days, then expired', async () => {
    await memberWith(['billing.certificates.manage']);
    const token = await loginToDashboard(app, EMAIL);
    // The test clock reads 2026-10-06 12:00 UTC.
    const validTo = new Date('2026-11-05T12:00:00Z');
    await uploadCertificate(token, bodyFor(createTestP12({ validTo })));

    expect((await listCertificates(token)).active?.state).toBe('expiring');

    clock.advance(31 * DAY_MS);
    const token2 = await loginToDashboard(app, EMAIL);
    expect((await listCertificates(token2)).active?.state).toBe('expired');
  });

  it("answers only the active Organization's certificates and signing log", async () => {
    const orgA = await memberWith(['billing.access'], '101000001');
    const orgB = await memberWith(['billing.access'], '101000002');
    const token = await loginToDashboard(app, EMAIL);
    const switchTo = (organizationId: Types.ObjectId) =>
      request(app)
        .post('/api/auth/active-organization')
        .set(browserHeaders)
        .set('Cookie', sessionCookie(token))
        .send({ organizationId: String(organizationId) });
    await switchTo(orgA);
    expect((await uploadCertificate(token)).status).toBe(201);
    await runWithTenant(orgA, () =>
      SigningEvent.create({
        documentRef: 'E310000000001',
        digestSha256: 'a'.repeat(64),
        actor: `user:${String(userId)}`,
        outcome: 'signed',
      }),
    );

    await switchTo(orgB);

    expect(await listCertificates(token)).toEqual({ active: null, superseded: [] });
    const log = signingEventListResponseSchema.parse(
      (await getAs(token, '/api/certificates/signing-events')).body,
    );
    expect(log).toMatchObject({ events: [], total: 0 });
  });

  it('is refused without billing.certificates.manage, and without a session', async () => {
    await memberWith(['billing.invoices.manage', 'billing.invoices.view']);
    const token = await loginToDashboard(app, EMAIL);

    expect((await getAs(token, '/api/certificates')).status).toBe(403);
    expect((await getAs(token, '/api/certificates/signing-events')).status).toBe(403);
    expect((await getAs(undefined, '/api/certificates')).status).toBe(401);
    expect((await getAs(undefined, '/api/certificates/signing-events')).status).toBe(401);
  });
});

describe('GET /api/certificates/signing-events', () => {
  /** Records a signing request in `organizationId`, as custody's `sign()` does. */
  const recordSigning = (
    organizationId: Types.ObjectId,
    documentRef: string,
    actor: string,
    outcome: 'signed' | 'certificate_expired' | 'no_active_certificate' | 'failed' = 'signed',
  ) =>
    runWithTenant(organizationId, () =>
      SigningEvent.create({ documentRef, digestSha256: 'b'.repeat(64), actor, outcome }),
    );

  it('lists every signing request, newest first, naming who or what asked', async () => {
    const organizationId = await memberWith(['billing.certificates.manage']);
    await recordSigning(organizationId, 'semilla', 'system:dgii-session');
    clock.advance(1000);
    await recordSigning(organizationId, 'E310000000001', `user:${String(userId)}`);
    await recordSigning(organizationId, 'E320000000001', 'apiClient:65f0c0ffee0000000000abcd');
    await recordSigning(
      organizationId,
      'E310000000002',
      `user:${String(userId)}`,
      'certificate_expired',
    );
    await recordSigning(organizationId, 'semilla', 'system:dgii-session', 'failed');

    const res = await getAs(await loginToDashboard(app, EMAIL), '/api/certificates/signing-events');

    expect(res.status).toBe(200);
    const { events, page, pageSize, total } = signingEventListResponseSchema.parse(res.body);
    expect({ page, pageSize, total }).toEqual({
      page: 1,
      pageSize: SIGNING_EVENTS_PAGE_SIZE,
      total: 5,
    });
    expect(
      events.map(({ documentRef, actor, outcome }) => ({ documentRef, actor, outcome })),
    ).toEqual([
      {
        documentRef: 'semilla',
        actor: { kind: 'system', name: 'dgii-session' },
        outcome: 'failed',
      },
      {
        documentRef: 'E310000000002',
        actor: { kind: 'user', name: 'Ana' },
        outcome: 'certificate_expired',
      },
      {
        documentRef: 'E320000000001',
        actor: { kind: 'apiClient', name: '65f0c0ffee0000000000abcd' },
        outcome: 'signed',
      },
      { documentRef: 'E310000000001', actor: { kind: 'user', name: 'Ana' }, outcome: 'signed' },
      {
        documentRef: 'semilla',
        actor: { kind: 'system', name: 'dgii-session' },
        outcome: 'signed',
      },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('b'.repeat(64));
  });

  it("shows what custody's sign() records, signed and refused", async () => {
    const organizationId = await memberWith(['billing.certificates.manage']);
    const custody = createCertificateCustody({
      dataKeys,
      logger: pino({ level: 'silent' }),
      now: clock.now,
    });
    const sign = (documentRef: string) =>
      runWithTenant(organizationId, () =>
        custody.sign({
          organizationId,
          digest: createHash('sha256').update(documentRef).digest(),
          documentRef,
          actor: `user:${String(userId)}`,
        }),
      );
    await expect(sign('E310000000001')).rejects.toBeInstanceOf(SigningRefusedError);
    const token = await loginToDashboard(app, EMAIL);
    expect((await uploadCertificate(token)).status).toBe(201);
    await sign('E310000000002');

    const { events } = signingEventListResponseSchema.parse(
      (await getAs(token, '/api/certificates/signing-events')).body,
    );

    expect(events.map(({ documentRef, outcome }) => [documentRef, outcome])).toEqual([
      ['E310000000002', 'signed'],
      ['E310000000001', 'no_active_certificate'],
    ]);
  });

  it('pages the log', async () => {
    const organizationId = await memberWith(['billing.certificates.manage']);
    for (let n = 0; n <= SIGNING_EVENTS_PAGE_SIZE; n++) {
      await recordSigning(organizationId, `E31${String(n).padStart(10, '0')}`, 'system:test');
    }
    const token = await loginToDashboard(app, EMAIL);

    const second = signingEventListResponseSchema.parse(
      (await getAs(token, '/api/certificates/signing-events?page=2')).body,
    );

    expect(second.total).toBe(SIGNING_EVENTS_PAGE_SIZE + 1);
    expect(second.events.map((event) => event.documentRef)).toEqual(['E310000000000']);
  });
});
