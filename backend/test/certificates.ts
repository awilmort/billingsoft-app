import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import forge from 'node-forge';

/**
 * PKCS#12 files for tests, built here because certificates must never be committed (the pre-commit
 * hook refuses them). Node's crypto creates keys; node-forge, which Node cannot replace here,
 * issues certificates and packs P12 files.
 */

export const TEST_P12_PASSWORD = 'clave del certificado';

interface TestKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
  forgePrivateKey: forge.pki.rsa.PrivateKey;
  forgePublicKey: forge.pki.rsa.PublicKey;
}

const keyPairs = new Map<string, TestKeyPair>();

/** The RSA key pair called `name`, generated once per test file: generating keys is slow. */
function keyPair(name: string, bits = 2048): TestKeyPair {
  const id = `${name}/${bits}`;
  let pair = keyPairs.get(id);
  if (!pair) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: bits });
    const forgePrivateKey = forge.pki.privateKeyFromPem(
      privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
    );
    pair = {
      privateKey,
      publicKey: createPublicKey(privateKey),
      forgePrivateKey,
      forgePublicKey: forge.pki.setRsaPublicKey(forgePrivateKey.n, forgePrivateKey.e),
    };
    keyPairs.set(id, pair);
  }
  return pair;
}

let nextSerial = 1;

function issueCertificate(
  subject: TestKeyPair,
  commonName: string,
  validity: { validFrom: Date; validTo: Date },
  issuer?: { pair: TestKeyPair; certificate: forge.pki.Certificate },
): forge.pki.Certificate {
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = subject.forgePublicKey;
  // Minimal DER (a leading 0x1 nibble, never a 0x00 byte), which OpenSSL insists on.
  certificate.serialNumber = `1${(nextSerial++).toString(16).padStart(7, '0')}`;
  certificate.validity.notBefore = validity.validFrom;
  certificate.validity.notAfter = validity.validTo;
  certificate.setSubject([
    { name: 'commonName', value: commonName },
    { name: 'countryName', value: 'DO' },
  ]);
  certificate.setIssuer(
    issuer ? issuer.certificate.subject.attributes : certificate.subject.attributes,
  );
  certificate.setExtensions(
    issuer
      ? [{ name: 'keyUsage', digitalSignature: true, nonRepudiation: true }]
      : [
          { name: 'basicConstraints', cA: true },
          { name: 'keyUsage', keyCertSign: true },
        ],
  );
  certificate.sign((issuer ?? { pair: subject }).pair.forgePrivateKey, forge.md.sha256.create());
  return certificate;
}

const derOf = (certificate: forge.pki.Certificate) =>
  Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(), 'binary');

export interface TestP12Options {
  password?: string;
  /** How the key is encrypted: `3des` as older tools export it, `aes256` as OpenSSL 3 does. */
  algorithm?: 'aes256' | '3des';
  validFrom?: Date;
  validTo?: Date;
  keyBits?: number;
  /** Packs the issuing CA's certificate too, as a CA's P12 files usually do. */
  withIssuer?: boolean;
  /** The key packed with the certificate: its own (default), another one, or none at all. */
  key?: 'own' | 'other' | 'none';
  /** Whether the file carries an integrity MAC (default true). */
  useMac?: boolean;
  /** Names the subject's key pair; different names give different keys. */
  keyName?: string;
}

export interface TestP12 {
  p12: Buffer;
  /** The certificate of the P12's key, DER, as issued. */
  certificateDer: Buffer;
  /** The certificate's public key, to verify signatures with. */
  publicKey: KeyObject;
  /** The certificate's private key as PKCS#8 DER: what must never be stored in the clear. */
  privateKeyDer: Buffer;
}

/** A PKCS#12 file with an RSA key and its certificate, valid throughout 2026 and 2027 by default. */
export function createTestP12({
  password = TEST_P12_PASSWORD,
  algorithm = 'aes256',
  validFrom = new Date('2026-01-01T00:00:00Z'),
  validTo = new Date('2027-12-31T23:59:59Z'),
  keyBits = 2048,
  withIssuer = false,
  key = 'own',
  useMac = true,
  keyName = 'subject',
}: TestP12Options = {}): TestP12 {
  const subject = keyPair(keyName, keyBits);
  const validity = { validFrom, validTo };
  const issuer = withIssuer
    ? (() => {
        const pair = keyPair('issuer');
        return { pair, certificate: issueCertificate(pair, 'Test CA', validity) };
      })()
    : undefined;
  const certificate = issueCertificate(subject, 'BillingSoft Test', validity, issuer);

  const packedKey = { own: subject, other: keyPair('other'), none: null }[key];
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(
    packedKey?.forgePrivateKey ?? null,
    issuer ? [certificate, issuer.certificate] : [certificate],
    password,
    { algorithm, useMac },
  );
  return {
    p12: Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary'),
    certificateDer: derOf(certificate),
    publicKey: subject.publicKey,
    privateKeyDer: subject.privateKey.export({ type: 'pkcs8', format: 'der' }),
  };
}

/** The AuthenticatedSafe of a P12 without MAC: the sequence of its SafeContents. */
function authenticatedSafe(pfx: forge.asn1.Asn1): forge.asn1.Asn1 {
  const contentInfo = (pfx.value as forge.asn1.Asn1[])[1]!;
  const octets = ((contentInfo.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
  return forge.asn1.fromDer(octets.value as string);
}

/**
 * One P12 holding the contents of both (built with `useMac: false`), e.g. two private keys, which
 * forge itself never packs into one file.
 */
export function combineP12s(first: Buffer, second: Buffer): Buffer {
  const [pfx, other] = [first, second].map((p12) => forge.asn1.fromDer(p12.toString('binary')));
  const combined = authenticatedSafe(pfx!);
  (combined.value as forge.asn1.Asn1[]).push(
    ...(authenticatedSafe(other!).value as forge.asn1.Asn1[]),
  );

  const contentInfo = (pfx!.value as forge.asn1.Asn1[])[1]!;
  const octets = ((contentInfo.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
  octets.value = forge.asn1.toDer(combined).getBytes();
  return Buffer.from(forge.asn1.toDer(pfx!).getBytes(), 'binary');
}
