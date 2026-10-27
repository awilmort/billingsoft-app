import { constants, createHash, publicDecrypt, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it, vi } from 'vitest';
import { C14nCanonicalization } from 'xml-crypto';
import { createTestP12 } from '../../../test/certificates';
import {
  SHA256_DIGEST_INFO_PREFIX,
  signerFor,
  verifiesXmlSignature,
} from '../../../test/xmlSignature';
import { signXml, XmlSigningError, type DigestSigner } from './xmlSignature';

const FIXTURES = new URL('../../../test/fixtures/xmldsig/', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8');

const testCertificate = createTestP12();
const sign = (xml: string) => signXml(xml, signerFor(testCertificate));

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml');
const canonical = (xml: string) =>
  new C14nCanonicalization().process(parse(xml).documentElement!, {}).toString();
const textOf = (xml: string, tag: string) =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1] ?? '';
/** Base64 as the JDK writes it, wrapped every 76 characters with an escaped CR. */
const base64Bytes = (value: string) => Buffer.from(value.replace(/&#13;|\s/g, ''), 'base64');

const verifies = (signedXml: string, certificateDer = testCertificate.certificateDer) =>
  verifiesXmlSignature(signedXml, certificateDer);

describe('signXml, against DGII’s own Java reference (Firmado de e-CF, 2023)', () => {
  // Each *.dgii-java-signed.xml is what DGII's Java sample (DgiiReferenceSigner.java) produced for
  // the matching input with a throwaway key. RSA PKCS#1 v1.5 is deterministic: the signature
  // DGII's code made verifies over the digest this signer asks for only if both canonicalized
  // SignedInfo — and so the whole document — byte for byte the same way.
  it.each([
    ['a live DGII semilla (CRLF, indentation, xmlns:xsi before xmlns:xsd)', 'semilla'],
    ['an e-CF with accents, escaped characters and the same namespaces', 'ecf'],
  ])('produces exactly what DGII’s reference signs, for %s', async (_case, name) => {
    const reference = fixture(`${name}.dgii-java-signed.xml`);
    const referenceSignature = base64Bytes(textOf(reference, 'SignatureValue'));
    const referenceCertificate = base64Bytes(textOf(reference, 'X509Certificate'));
    const publicKey = new X509Certificate(referenceCertificate).publicKey;

    const signDigest = vi.fn<DigestSigner>((digest) => {
      // The reference signature is over this very digest: identical canonical SignedInfo.
      expect(
        publicDecrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, referenceSignature),
      ).toEqual(Buffer.concat([SHA256_DIGEST_INFO_PREFIX, digest]));
      return Promise.resolve({ value: referenceSignature, certificateDer: referenceCertificate });
    });

    const signed = await signXml(fixture(`${name}.xml`), signDigest);

    expect(signDigest).toHaveBeenCalledOnce();
    expect(textOf(signed, 'DigestValue')).toBe(textOf(reference, 'DigestValue'));
    const unwrapBase64 = (xml: string) => xml.replace(/&#13;\n/g, '');
    expect(canonical(signed)).toBe(canonical(unwrapBase64(reference)));
  });
});

describe('signXml', () => {
  const SIMPLE = '<ECF>\n  <eNCF>E310000000001</eNCF>\n</ECF>';

  it('appends the enveloped signature DGII specifies, as the last element', async () => {
    const signed = await sign(SIMPLE);

    expect(signed).toBe(
      '<?xml version="1.0" encoding="utf-8"?><ECF><eNCF>E310000000001</eNCF>' +
        '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>' +
        '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></CanonicalizationMethod>' +
        '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></SignatureMethod>' +
        '<Reference URI=""><Transforms>' +
        '<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>' +
        '</Transforms><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></DigestMethod>' +
        `<DigestValue>${textOf(signed, 'DigestValue')}</DigestValue></Reference></SignedInfo>` +
        `<SignatureValue>${textOf(signed, 'SignatureValue')}</SignatureValue>` +
        '<KeyInfo><X509Data><X509Certificate>' +
        testCertificate.certificateDer.toString('base64') +
        '</X509Certificate></X509Data></KeyInfo></Signature></ECF>',
    );
  });

  it('puts every element of the signature in the XML-DSig namespace', async () => {
    const signature = parse(await sign(SIMPLE)).getElementsByTagName('Signature')[0]!;
    const elements = [signature, ...Array.from(signature.getElementsByTagName('*'))];

    expect(elements.map((element) => element.namespaceURI)).toEqual(
      elements.map(() => 'http://www.w3.org/2000/09/xmldsig#'),
    );
    expect(elements.map((element) => element.localName)).toContain('SignatureValue');
    expect(elements.map((element) => element.localName)).toContain('X509Certificate');
  });

  it('digests the document without its indentation, as DGII loads it', async () => {
    const signed = await sign(SIMPLE);

    const expected = createHash('sha256')
      .update('<ECF><eNCF>E310000000001</eNCF></ECF>')
      .digest('base64');
    expect(textOf(signed, 'DigestValue')).toBe(expected);
  });

  it('produces a signature an independent XML-DSig verifier accepts', async () => {
    expect(verifies(await sign(fixture('ecf.xml')))).toBe(true);
  });

  it('produces a signature that no longer verifies once the document changes', async () => {
    const signed = await sign(fixture('ecf.xml'));

    expect(verifies(signed.replace('1180.00', '1.00'))).toBe(false);
    expect(verifies(signed, createTestP12({ keyName: 'other' }).certificateDer)).toBe(false);
  });

  it('keeps whitespace that is content, and every character that needs escaping', async () => {
    const xml =
      '<ECF><Nombre>  Juan &amp; Ana &lt;JA&gt; "Ñoño" \'x\'  </Nombre>' +
      '<Nota>línea&#13;\nsiguiente\ttab</Nota><Vacio></Vacio></ECF>';

    const signed = await sign(xml);

    expect(verifies(signed)).toBe(true);
    // Written per DGII's escaping table (xmlWriter.ts), not left raw.
    expect(signed).toContain(
      '<Nombre>  Juan &amp; Ana &lt;JA&gt; &quot;Ñoño&quot; &apos;x&apos;  </Nombre>',
    );
    expect(parse(signed).getElementsByTagName('Nombre')[0]!.textContent).toBe(
      '  Juan & Ana <JA> "Ñoño" \'x\'  ',
    );
    expect(parse(signed).getElementsByTagName('Nota')[0]!.textContent).toBe(
      'línea\r\nsiguiente\ttab',
    );
  });

  it('includes the root’s namespace declarations in what it signs (inclusive C14N)', async () => {
    const declarations =
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"';
    const plain = await sign('<ECF><a>1</a></ECF>');
    const withNamespaces = await sign(`<ECF ${declarations}><a>1</a></ECF>`);

    expect(verifies(withNamespaces)).toBe(true);
    expect(textOf(withNamespaces, 'DigestValue')).not.toBe(textOf(plain, 'DigestValue'));
  });

  it('asks for exactly one signature, over a SHA-256 digest', async () => {
    const signDigest = vi.fn(signerFor(testCertificate));

    await signXml(SIMPLE, signDigest);

    expect(signDigest).toHaveBeenCalledOnce();
    expect(signDigest.mock.calls[0]![0]).toHaveLength(32);
  });

  describe('refuses', () => {
    it.each([
      ['malformed XML', '<ECF><eNCF>E31</ECF>'],
      ['an empty document', ''],
      ['text that is not XML', 'factura'],
    ])('%s', async (_case, xml) => {
      await expect(sign(xml)).rejects.toThrow(XmlSigningError);
    });

    it('a document that is already signed', async () => {
      await expect(sign(await sign(SIMPLE))).rejects.toThrow(/already signed/);
    });

    it('to return a signature that does not verify, e.g. from the wrong key', async () => {
      const otherKey = createTestP12({ keyName: 'other' });
      const mismatched: DigestSigner = async (digest) => ({
        value: (await signerFor(otherKey)(digest)).value,
        certificateDer: testCertificate.certificateDer,
      });

      await expect(signXml(SIMPLE, mismatched)).rejects.toThrow(/failed its own verification/);
    });
  });
});
