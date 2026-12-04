import { constants, createPrivateKey, privateEncrypt, type X509Certificate } from 'node:crypto';
import type { SigningOutcome } from '@billingsoft/shared';
import mongoose, { Types, type ClientSession, type HydratedDocument } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId, TenantIsolationError } from '../../tenancy/tenantContext';
import { Certificate, type CertificateAttributes } from './certificate.model';
import { certificateState } from './certificateState';
import type { DataKeyProvider, EncryptionContext } from './dataKeys';
import { openEnvelope, sealEnvelope, type Envelope } from './keyEnvelope';
import { InvalidP12Error, readP12, type InvalidP12Reason } from './p12';
import { SigningEvent } from './signingEvent.model';

/**
 * Certificate custody (BILLINGSOFT_ARCHITECTURE.md §4.4; threat model in THREAT_MODEL.md): the only
 * code that ever holds an Organization's decrypted private key. It stores an uploaded certificate's
 * key under envelope encryption, and signs digests with it, and that is all — there is no way to
 * get the key back out. Both operations act for the current tenant context only: never in platform
 * mode, so not even a BillingSoft operator can sign in an Organization's name.
 */

export type CertificateDocument = HydratedDocument<CertificateAttributes>;

/** The smallest RSA key accepted: shorter ones no longer count as secure (NIST SP 800-131A). */
const MIN_RSA_BITS = 2048;

/** DER prefix of a PKCS#1 v1.5 DigestInfo for SHA-256 (RFC 8017 §9.2, note 1). */
const SHA256_DIGEST_INFO_PREFIX = Buffer.from('3031300d060960864801650304020105000420', 'hex');
const SHA256_BYTES = 32;

export interface UploadCertificateInput {
  /** The PKCS#12 file (.p12/.pfx). */
  p12: Buffer;
  password: string;
  /** Who uploaded it: `user:<id>` or `apiClient:<id>`. */
  uploadedBy: string;
}

export interface SignRequest {
  /** Must be the current tenant context's Organization. */
  organizationId: Types.ObjectId;
  /** The SHA-256 digest to sign (32 bytes). The document itself never reaches custody. */
  digest: Buffer;
  /** What is being signed, e.g. an e-NCF or "semilla", for the audit trail. */
  documentRef: string;
  /** Who or what asked: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
  actor: string;
}

export interface Signature {
  /** RSASSA-PKCS1-v1_5 over the digest: what an RSA-SHA256 XML signature's SignatureValue holds. */
  value: Buffer;
  certificateId: Types.ObjectId;
  /** The certificate of the key that signed (DER), which the signed document embeds. */
  certificateDer: Buffer;
}

export type SigningRefusal = Exclude<SigningOutcome, 'signed' | 'failed'>;

/** Signing was refused: the Organization has no certificate it may sign with right now. */
export class SigningRefusedError extends Error {
  constructor(readonly reason: SigningRefusal) {
    super(`Signing refused: ${reason}`);
    this.name = 'SigningRefusedError';
  }
}

export interface CertificateCustodyDependencies {
  dataKeys: DataKeyProvider;
  logger: Logger;
  now: () => Date;
}

/**
 * Binds a private key's data key to its Organization and certificate record: KMS refuses to unwrap
 * it for any other, so an envelope copied onto another record cannot be opened there.
 */
function encryptionContext(
  organizationId: Types.ObjectId,
  certificateId: Types.ObjectId,
): EncryptionContext {
  return { organizationId: String(organizationId), certificateId: String(certificateId) };
}

/** Why the certificate cannot be used to sign at `at`, or null when it can. */
function validityRefusal(
  certificate: Pick<CertificateAttributes, 'validFrom' | 'validTo'>,
  at: Date,
): SigningRefusal | null {
  switch (certificateState(certificate, at)) {
    case 'not_yet_valid':
      return 'certificate_not_yet_valid';
    case 'expired':
      return 'certificate_expired';
    default:
      return null;
  }
}

const P12_PROBLEMS: Record<InvalidP12Reason, { field: 'p12' | 'password'; message: string }> = {
  unreadable: { field: 'p12', message: 'El archivo no es un certificado .p12 o .pfx válido.' },
  wrong_password: { field: 'password', message: 'La contraseña del certificado no es correcta.' },
  no_private_key: {
    field: 'p12',
    message: 'El archivo no contiene la clave privada del certificado.',
  },
  several_private_keys: {
    field: 'p12',
    message: 'El archivo contiene más de una clave privada: exporte solo la del certificado.',
  },
  no_matching_certificate: {
    field: 'p12',
    message: 'El archivo no contiene el certificado de su clave privada.',
  },
  too_slow: { field: 'p12', message: 'El archivo tardó demasiado en procesarse y fue rechazado.' },
};

const invalidUpload = (field: 'p12' | 'password', message: string) =>
  new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', { [field]: message });

/** Why the certificate cannot become the Organization's signing certificate, or null. */
function uploadProblem(
  privateKeyDer: Buffer,
  certificate: X509Certificate,
  at: Date,
): string | null {
  const key = createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'rsa') {
    return 'El certificado debe usar una clave RSA, la que exige la DGII.';
  }
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) {
    return `La clave del certificado debe ser de al menos ${MIN_RSA_BITS} bits.`;
  }
  switch (
    validityRefusal({ validFrom: certificate.validFromDate, validTo: certificate.validToDate }, at)
  ) {
    case 'certificate_not_yet_valid':
      return 'El certificado todavía no es válido.';
    case 'certificate_expired':
      return 'El certificado está vencido.';
    default:
      return null;
  }
}

/** RSASSA-PKCS1-v1_5 (RFC 8017 §8.2) over a SHA-256 digest that was computed elsewhere. */
function signSha256Digest(privateKeyDer: Buffer, digest: Buffer): Buffer {
  const key = createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
  return privateEncrypt(
    { key, padding: constants.RSA_PKCS1_PADDING },
    Buffer.concat([SHA256_DIGEST_INFO_PREFIX, digest]),
  );
}

/**
 * Retires the Organization's active certificate, if it has one: it keeps its metadata for the
 * record, its private key is deleted, and it can never sign again. Returns whether there was one.
 * Takes the Organization explicitly so that it works in platform mode too.
 */
export async function supersedeActiveCertificate(
  organizationId: Types.ObjectId,
  at: Date,
  session: ClientSession,
): Promise<boolean> {
  const { modifiedCount } = await Certificate.updateOne(
    { organizationId, status: 'active' },
    { $set: { status: 'superseded', supersededAt: at }, $unset: { privateKey: 1 } },
    { session },
  );
  return modifiedCount > 0;
}

export function createCertificateCustody({
  dataKeys,
  logger,
  now,
}: CertificateCustodyDependencies) {
  /**
   * Makes a PKCS#12 file the current Organization's signing certificate, superseding (and deleting
   * the key of) the one before. The file is checked first: exactly one RSA key of at least 2048
   * bits, with its certificate, valid today. Throws a 400 `AppError` naming what is wrong.
   */
  async function upload({
    p12,
    password,
    uploadedBy,
  }: UploadCertificateInput): Promise<CertificateDocument> {
    const organizationId = currentOrganizationId('Certificate upload');
    const at = now();

    let contents;
    try {
      contents = await readP12(p12, password);
    } catch (err) {
      if (!(err instanceof InvalidP12Error)) throw err;
      const { field, message } = P12_PROBLEMS[err.reason];
      throw invalidUpload(field, message);
    }

    const { privateKeyDer, certificate } = contents;
    const certificateId = new Types.ObjectId();
    let privateKey: Envelope;
    try {
      const problem = uploadProblem(privateKeyDer, certificate, at);
      if (problem) throw invalidUpload('p12', problem);
      privateKey = await sealEnvelope(
        dataKeys,
        privateKeyDer,
        encryptionContext(organizationId, certificateId),
      );
    } finally {
      privateKeyDer.fill(0);
    }

    const created = await mongoose.connection.transaction(async (session) => {
      await supersedeActiveCertificate(organizationId, at, session);
      const [document] = await Certificate.create(
        [
          {
            _id: certificateId,
            certificateDer: certificate.raw,
            subject: certificate.subject,
            issuer: certificate.issuer,
            serialNumber: certificate.serialNumber,
            thumbprintSha256: certificate.fingerprint256.replaceAll(':', '').toLowerCase(),
            validFrom: certificate.validFromDate,
            validTo: certificate.validToDate,
            privateKey,
            uploadedBy,
          },
        ],
        { session },
      );
      return document!;
    });

    logger.info(
      {
        audit: 'certificate_uploaded',
        organizationId: String(organizationId),
        certificateId: String(certificateId),
        uploadedBy,
        thumbprintSha256: created.thumbprintSha256,
      },
      'Signing certificate uploaded',
    );
    return created;
  }

  /**
   * Signs `digest` with the current Organization's active certificate. Every call is recorded as a
   * SigningEvent, and the signature is returned only once that record is stored. Throws
   * `SigningRefusedError` when there is no certificate valid now.
   */
  async function sign({
    organizationId,
    digest,
    documentRef,
    actor,
  }: SignRequest): Promise<Signature> {
    if (digest.length !== SHA256_BYTES) {
      throw new Error(`sign() takes a SHA-256 digest (${SHA256_BYTES} bytes)`);
    }
    if (!currentOrganizationId('Signing').equals(organizationId)) {
      throw new TenantIsolationError('Refusing to sign for an Organization other than the tenant');
    }

    const record = (outcome: SigningOutcome, certificateId?: Types.ObjectId) =>
      SigningEvent.create({
        certificateId,
        documentRef,
        digestSha256: digest.toString('hex'),
        actor,
        outcome,
      });

    const certificate = await Certificate.findOne({ status: 'active' }).select('+privateKey');
    const refusal = certificate ? validityRefusal(certificate, now()) : 'no_active_certificate';
    if (refusal) {
      await record(refusal, certificate?._id);
      throw new SigningRefusedError(refusal);
    }
    const active = certificate!;

    let value: Buffer;
    try {
      const privateKeyDer = await openEnvelope(
        dataKeys,
        active.privateKey as Envelope,
        encryptionContext(organizationId, active._id),
      );
      try {
        value = signSha256Digest(privateKeyDer, digest);
      } finally {
        privateKeyDer.fill(0);
      }
    } catch (err) {
      // The original error matters more than a failure to record it: log that, rethrow this.
      await record('failed', active._id).catch((recordError: unknown) => {
        logger.error({ err: recordError }, 'Could not record a failed signing request');
      });
      throw err;
    }

    await record('signed', active._id);
    // A plain Buffer, not the document's MongooseBuffer: callers get bytes, nothing tied to the model.
    return { value, certificateId: active._id, certificateDer: Buffer.from(active.certificateDer) };
  }

  return { upload, sign };
}

export type CertificateCustody = ReturnType<typeof createCertificateCustody>;
