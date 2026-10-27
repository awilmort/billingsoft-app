import { constants, createPrivateKey, privateEncrypt, X509Certificate } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import type { DigestSigner } from '../src/modules/dgii/xmlSignature';
import type { TestP12 } from './certificates';

export const SHA256_DIGEST_INFO_PREFIX = Buffer.from(
  '3031300d060960864801650304020105000420',
  'hex',
);

/** Signs digests with a test certificate's key, as custody's `sign()` does with a real one. */
export function signerFor(certificate: TestP12): DigestSigner {
  const key = createPrivateKey({ key: certificate.privateKeyDer, format: 'der', type: 'pkcs8' });
  return (digest) =>
    Promise.resolve({
      value: privateEncrypt(
        { key, padding: constants.RSA_PKCS1_PADDING },
        Buffer.concat([SHA256_DIGEST_INFO_PREFIX, digest]),
      ),
      certificateDer: certificate.certificateDer,
    });
}

/** Whether an independent XML-DSig verifier (xml-crypto) accepts `signedXml` from `certificateDer`. */
export function verifiesXmlSignature(signedXml: string, certificateDer: Buffer): boolean {
  const document = new DOMParser().parseFromString(signedXml, 'text/xml');
  const signature = document.getElementsByTagNameNS(
    'http://www.w3.org/2000/09/xmldsig#',
    'Signature',
  )[0];
  const verifier = new SignedXml({
    publicCert: new X509Certificate(certificateDer).toString(),
    getCertFromKeyInfo: () => null,
  });
  try {
    verifier.loadSignature(signature!);
    return verifier.checkSignature(signedXml);
  } catch {
    return false;
  }
}
