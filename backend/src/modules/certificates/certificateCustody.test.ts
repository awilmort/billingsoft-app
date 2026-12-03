import { createHash, verify } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../lib/errors';
import { createTestP12, TEST_P12_PASSWORD, type TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { createOrganization, createUser } from '../../../test/fixtures';
import { runAsPlatform, runWithTenant, TenantIsolationError } from '../../tenancy/tenantContext';
import { Certificate } from './certificate.model';
import {
  createCertificateCustody,
  SigningRefusedError,
  type CertificateCustody,
  type SignRequest,
} from './certificateCustody';
import { SigningEvent } from './signingEvent.model';
import { userActor } from '../../lib/actor';

useTestDatabase();

const logger = pino({ level: 'silent' });
const SIGNED_INFO = Buffer.from('<SignedInfo>…</SignedInfo>');
const DIGEST = createHash('sha256').update(SIGNED_INFO).digest();

let dataKeys: LocalDataKeys;
let custody: CertificateCustody;
let currentTime: Date;
let orgA: Types.ObjectId;
let orgB: Types.ObjectId;
let userId: Types.ObjectId;

beforeEach(async () => {
  dataKeys = new LocalDataKeys();
  currentTime = new Date('2026-10-06T12:00:00Z');
  custody = createCertificateCustody({ dataKeys, logger, now: () => currentTime });
  orgA = await createOrganization('101000001');
  orgB = await createOrganization('101000002');
  userId = await createUser('contadora@example.com');
});

const upload = (organizationId: Types.ObjectId, fixture: TestP12, password = TEST_P12_PASSWORD) =>
  runWithTenant(organizationId, () =>
    custody.upload({ p12: fixture.p12, password, uploadedBy: userActor(userId) }),
  );

const signRequest = (organizationId: Types.ObjectId): SignRequest => ({
  organizationId,
  digest: DIGEST,
  documentRef: 'E310000000001',
  actor: `user:${String(userId)}`,
});

const sign = (organizationId: Types.ObjectId, request = signRequest(organizationId)) =>
  runWithTenant(organizationId, () => custody.sign(request));

/** The stored certificate documents exactly as in the database, bypassing Mongoose. */
const rawCertificates = () =>
  mongoose.connection.db!.collection('certificates').find().sort({ createdAt: 1 }).toArray();

const signingEvents = (organizationId: Types.ObjectId) =>
  runWithTenant(organizationId, () => SigningEvent.find().sort({ createdAt: 1 }).lean());

/** The field errors of the 400 an upload was refused with. */
async function uploadErrors(promise: Promise<unknown>) {
  const err = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).status).toBe(400);
  return (err as AppError).fields;
}

describe('upload', () => {
  it("stores the certificate's details, and its private key only encrypted", async () => {
    const fixture = createTestP12();

    const certificate = await upload(orgA, fixture);

    expect(certificate).toMatchObject({
      status: 'active',
      subject: 'CN=BillingSoft Test\nC=DO',
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: new Date('2027-12-31T23:59:59Z'),
      thumbprintSha256: createHash('sha256').update(fixture.certificateDer).digest('hex'),
    });
    expect(certificate.organizationId).toEqual(orgA);
    expect(certificate.uploadedBy).toEqual(userActor(userId));
    expect(Buffer.from(certificate.certificateDer)).toEqual(fixture.certificateDer);

    // What a database copy holds: neither the key, the P12, nor its password, in any form.
    const [raw] = await rawCertificates();
    const stored = Buffer.from(JSON.stringify(raw));
    const bson = Buffer.from(mongoose.mongo.BSON.serialize(raw!));
    for (const secret of [
      fixture.privateKeyDer,
      fixture.p12,
      Buffer.from(TEST_P12_PASSWORD),
      Buffer.from(fixture.privateKeyDer.toString('base64')),
    ]) {
      expect(bson.includes(secret)).toBe(false);
      expect(stored.includes(secret)).toBe(false);
    }
    expect(Object.keys(raw!.privateKey as object).sort()).toEqual([
      'ciphertext',
      'iv',
      'masterKeyId',
      'tag',
      'wrappedDataKey',
    ]);
    expect(dataKeys.generated).toBe(1);
  });

  it('never loads the encrypted key unless a query asks for it', async () => {
    await upload(orgA, createTestP12());

    const certificate = await runWithTenant(orgA, () => Certificate.findOne());

    expect(certificate!.privateKey).toBeUndefined();
    expect(certificate!.toJSON()).not.toHaveProperty('privateKey');
  });

  it('accepts a certificate packed with its issuer, and a legacy 3DES file', async () => {
    const chained = createTestP12({ withIssuer: true });
    expect(Buffer.from((await upload(orgA, chained)).certificateDer)).toEqual(
      chained.certificateDer,
    );

    const legacy = createTestP12({ algorithm: '3des', keyName: 'legacy' });
    expect(Buffer.from((await upload(orgA, legacy)).certificateDer)).toEqual(legacy.certificateDer);
  });

  it('supersedes the previous certificate and deletes its private key', async () => {
    const first = await upload(orgA, createTestP12());
    const second = await upload(orgA, createTestP12({ keyName: 'renewed' }));

    const [oldRaw, newRaw] = await rawCertificates();
    expect(oldRaw).toMatchObject({ _id: first._id, status: 'superseded' });
    expect(oldRaw!.supersededAt).toEqual(currentTime);
    expect(oldRaw).not.toHaveProperty('privateKey');
    expect(newRaw).toMatchObject({ _id: second._id, status: 'active' });
    expect(newRaw).toHaveProperty('privateKey');
  });

  it("leaves other Organizations' certificates alone", async () => {
    const fromB = await upload(orgB, createTestP12({ keyName: 'b' }));

    await upload(orgA, createTestP12());
    await upload(orgA, createTestP12({ keyName: 'renewed' }));

    const stillActive = await runWithTenant(orgB, () => Certificate.findOne({ status: 'active' }));
    expect(stillActive!._id).toEqual(fromB._id);
  });

  it('allows only one active certificate per Organization, in the database itself', async () => {
    await upload(orgA, createTestP12());
    const [raw] = await rawCertificates();

    await expect(
      mongoose.connection
        .db!.collection('certificates')
        .insertOne({ ...raw, _id: new Types.ObjectId() }),
    ).rejects.toThrow(/duplicate key/);
  });

  describe('refuses, storing nothing and asking KMS for nothing,', () => {
    it.each([
      [
        'a wrong password',
        createTestP12(),
        'otra clave',
        { password: 'La contraseña del certificado no es correcta.' },
      ],
      [
        'a file that is not a P12',
        { ...createTestP12(), p12: Buffer.from('no es un certificado') },
        TEST_P12_PASSWORD,
        { p12: 'El archivo no es un certificado .p12 o .pfx válido.' },
      ],
      [
        'a file without private key',
        createTestP12({ key: 'none' }),
        TEST_P12_PASSWORD,
        { p12: 'El archivo no contiene la clave privada del certificado.' },
      ],
      [
        'a key without its certificate',
        createTestP12({ key: 'other' }),
        TEST_P12_PASSWORD,
        { p12: 'El archivo no contiene el certificado de su clave privada.' },
      ],
      [
        'a key below 2048 bits',
        createTestP12({ keyBits: 1024, keyName: 'weak' }),
        TEST_P12_PASSWORD,
        { p12: 'La clave del certificado debe ser de al menos 2048 bits.' },
      ],
      [
        'an expired certificate',
        createTestP12({ validTo: new Date('2026-10-01T00:00:00Z') }),
        TEST_P12_PASSWORD,
        { p12: 'El certificado está vencido.' },
      ],
      [
        'a certificate not valid yet',
        createTestP12({ validFrom: new Date('2026-11-01T00:00:00Z') }),
        TEST_P12_PASSWORD,
        { p12: 'El certificado todavía no es válido.' },
      ],
    ])('%s', async (_name, fixture, password, fields) => {
      expect(await uploadErrors(upload(orgA, fixture, password))).toEqual(fields);
      expect(await rawCertificates()).toEqual([]);
      expect(dataKeys.generated).toBe(0);
    });
  });

  it('keeps the previous certificate when the new one is refused', async () => {
    const first = await upload(orgA, createTestP12());

    await uploadErrors(upload(orgA, createTestP12({ keyName: 'renewed' }), 'otra clave'));

    const [raw] = await rawCertificates();
    expect(raw).toMatchObject({ _id: first._id, status: 'active' });
    expect((await sign(orgA)).certificateId).toEqual(first._id);
  });

  it('stores nothing when KMS cannot be reached', async () => {
    vi.spyOn(dataKeys, 'generate').mockRejectedValueOnce(new Error('KMS unavailable'));

    await expect(upload(orgA, createTestP12())).rejects.toThrow('KMS unavailable');
    expect(await rawCertificates()).toEqual([]);
  });

  it('runs only in a tenant context, never in platform mode or without one', async () => {
    const input = {
      p12: createTestP12().p12,
      password: TEST_P12_PASSWORD,
      uploadedBy: userActor(userId),
    };

    await expect(custody.upload(input)).rejects.toThrow(TenantIsolationError);
    await expect(
      runAsPlatform({ reason: 'test', actor: 'platform:test', logger }, () =>
        custody.upload(input),
      ),
    ).rejects.toThrow(TenantIsolationError);
    expect(await rawCertificates()).toEqual([]);
  });
});

describe('sign', () => {
  it('signs the digest with the active key: a valid RSA-SHA256 signature of the data', async () => {
    const fixture = createTestP12();
    const certificate = await upload(orgA, fixture);

    const signature = await sign(orgA);

    expect(verify('sha256', SIGNED_INFO, fixture.publicKey, signature.value)).toBe(true);
    expect(signature.certificateId).toEqual(certificate._id);
    expect(signature.certificateDer).toEqual(fixture.certificateDer);
  });

  it('records who asked, for which document, with which certificate', async () => {
    const certificate = await upload(orgA, createTestP12());

    await sign(orgA);

    expect(await signingEvents(orgA)).toEqual([
      expect.objectContaining({
        organizationId: orgA,
        certificateId: certificate._id,
        documentRef: 'E310000000001',
        digestSha256: DIGEST.toString('hex'),
        actor: `user:${String(userId)}`,
        outcome: 'signed',
        createdAt: expect.any(Date) as Date,
      }),
    ]);
  });

  it('decrypts the key through KMS on every call, never caching it', async () => {
    await upload(orgA, createTestP12());

    await sign(orgA);
    await sign(orgA);

    expect(dataKeys.unwrapped).toBe(2);
  });

  it('signs with the newest certificate once another is uploaded', async () => {
    await upload(orgA, createTestP12());
    const renewed = createTestP12({ keyName: 'renewed' });
    await upload(orgA, renewed);

    const signature = await sign(orgA);

    expect(verify('sha256', SIGNED_INFO, renewed.publicKey, signature.value)).toBe(true);
  });

  describe('refuses, and records the refusal,', () => {
    it('without an active certificate', async () => {
      await expect(sign(orgA)).rejects.toThrow(SigningRefusedError);

      const [event] = await signingEvents(orgA);
      expect(event).toMatchObject({ outcome: 'no_active_certificate' });
      expect(event).not.toHaveProperty('certificateId');
    });

    it('once the certificate has expired', async () => {
      const certificate = await upload(orgA, createTestP12());
      currentTime = new Date('2028-01-01T00:00:00Z');

      await expect(sign(orgA)).rejects.toMatchObject({ reason: 'certificate_expired' });
      expect(await signingEvents(orgA)).toEqual([
        expect.objectContaining({ outcome: 'certificate_expired', certificateId: certificate._id }),
      ]);
    });

    it('before the certificate is valid', async () => {
      await upload(orgA, createTestP12());
      currentTime = new Date('2025-12-31T00:00:00Z');

      await expect(sign(orgA)).rejects.toMatchObject({ reason: 'certificate_not_yet_valid' });
      expect(await signingEvents(orgA)).toEqual([
        expect.objectContaining({ outcome: 'certificate_not_yet_valid' }),
      ]);
    });
  });

  it('records a failure, and passes its error on, when KMS cannot decrypt', async () => {
    await upload(orgA, createTestP12());
    vi.spyOn(dataKeys, 'unwrap').mockRejectedValueOnce(new Error('KMS unavailable'));

    await expect(sign(orgA)).rejects.toThrow('KMS unavailable');
    expect(await signingEvents(orgA)).toEqual([expect.objectContaining({ outcome: 'failed' })]);
  });

  it('withholds the signature when its audit record cannot be stored', async () => {
    await upload(orgA, createTestP12());
    vi.spyOn(SigningEvent, 'create').mockRejectedValueOnce(new Error('database down'));

    await expect(sign(orgA)).rejects.toThrow('database down');
  });

  describe('keeps Organizations apart:', () => {
    it("an Organization without a certificate cannot use another's", async () => {
      await upload(orgA, createTestP12());

      await expect(sign(orgB)).rejects.toMatchObject({ reason: 'no_active_certificate' });
      expect(await signingEvents(orgA)).toEqual([]);
    });

    it("an encrypted key copied onto another Organization's record does not open there", async () => {
      await upload(orgA, createTestP12());
      await upload(orgB, createTestP12({ keyName: 'b' }));
      const certificates = mongoose.connection.db!.collection('certificates');
      const fromA = await certificates.findOne({ organizationId: orgA });
      await certificates.updateOne(
        { organizationId: orgB },
        { $set: { privateKey: fromA!.privateKey as unknown } },
      );

      await expect(sign(orgB)).rejects.toThrow();
      expect(await signingEvents(orgB)).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    });

    it('lets two Organizations sign independently, each with its own key and data key', async () => {
      const fixtureA = createTestP12({ keyName: 'a' });
      const fixtureB = createTestP12({ keyName: 'b' });
      await upload(orgA, fixtureA);
      await upload(orgB, fixtureB);

      const [signedA, signedB] = await Promise.all([sign(orgA), sign(orgB)]);

      expect(verify('sha256', SIGNED_INFO, fixtureA.publicKey, signedA.value)).toBe(true);
      expect(verify('sha256', SIGNED_INFO, fixtureB.publicKey, signedB.value)).toBe(true);
      expect(verify('sha256', SIGNED_INFO, fixtureB.publicKey, signedA.value)).toBe(false);
      expect(signedA.certificateDer).toEqual(fixtureA.certificateDer);
      const [rawA, rawB] = await rawCertificates();
      const wrapped = (raw: typeof rawA) =>
        (raw!.privateKey as { wrappedDataKey: { buffer: Buffer } }).wrappedDataKey.buffer;
      expect(wrapped(rawA)).not.toEqual(wrapped(rawB));
      expect(await signingEvents(orgA)).toHaveLength(1);
      expect(await signingEvents(orgB)).toHaveLength(1);
    });

    it('signs only for the tenant context it runs in', async () => {
      await upload(orgA, createTestP12());

      await expect(sign(orgB, signRequest(orgA))).rejects.toThrow(TenantIsolationError);
      await expect(custody.sign(signRequest(orgA))).rejects.toThrow(TenantIsolationError);
      await expect(
        runAsPlatform({ reason: 'test', actor: 'platform:test', logger }, () =>
          custody.sign(signRequest(orgA)),
        ),
      ).rejects.toThrow(TenantIsolationError);
      expect(await signingEvents(orgA)).toEqual([]);
    });
  });

  it.each([0, 20, 64])('takes only a SHA-256 digest, not %i bytes', async (length) => {
    await upload(orgA, createTestP12());

    await expect(
      sign(orgA, { ...signRequest(orgA), digest: Buffer.alloc(length) }),
    ).rejects.toThrow(/SHA-256/);
    expect(dataKeys.unwrapped).toBe(0);
  });
});
