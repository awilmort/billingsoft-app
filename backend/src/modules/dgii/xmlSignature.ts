import { createHash } from 'node:crypto';
import { DOMParser, type Document, type Element, type Node } from '@xmldom/xmldom';
import { C14nCanonicalization, findAncestorNs, SignedXml } from 'xml-crypto';
import { serializeElement, XML_DECLARATION } from './xmlWriter';

/**
 * DGII's XML signature (BILLINGSOFT_ARCHITECTURE.md §3.3), as DGII's own "Firmado de e-CF" (March
 * 2023) specifies it and as verified in implementation plan 2.2 — see XMLDSIG_VERIFICATION.md:
 * enveloped W3C XML-DSig over the whole document (`Reference URI=""`), inclusive C14N 1.0 without
 * comments, RSA-SHA256, SHA-256 digest, and only the certificate in `KeyInfo`. Not XAdES.
 */

const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const ENVELOPED_SIGNATURE = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

/** What signing a digest gives back: what custody's `sign()` returns. */
export interface DigestSignature {
  /** RSASSA-PKCS1-v1_5 over the digest. */
  value: Buffer;
  /** DER of the certificate whose key signed. */
  certificateDer: Buffer;
}

/**
 * Signs a SHA-256 digest with an Organization's key: custody's `sign()`, bound by the caller to the
 * Organization, the document and the actor (certificateCustody.ts).
 */
export type DigestSigner = (digest: Buffer) => Promise<DigestSignature>;

/** The document could not be signed as given. */
export class XmlSigningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlSigningError';
  }
}

function parse(xml: string): Document {
  try {
    return new DOMParser({
      onError: (level, message) => {
        // Warnings (e.g. a missing XML declaration) do not change the document.
        if (level !== 'warning') throw new Error(message);
      },
    }).parseFromString(xml, 'text/xml');
  } catch (err) {
    throw new XmlSigningError(`Not well-formed XML: ${(err as Error).message}`);
  }
}

/**
 * Removes whitespace-only text nodes, i.e. the indentation between elements: DGII signs and
 * verifies "without preserving whitespace" (every sample in Firmado de e-CF loads the document
 * with `preserveWhiteSpace = false`). Removing it before signing, and sending the document
 * without it, keeps the digest the same however a verifier loads the document.
 */
function removeInsignificantWhitespace(node: Node): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === child.TEXT_NODE && /^\s*$/.test(child.nodeValue ?? '')) {
      node.removeChild(child);
    } else {
      removeInsignificantWhitespace(child);
    }
  }
}

const sha256Base64 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');

/** The `Signature` element DGII expects, before its `SignatureValue` and `KeyInfo` exist. */
function signatureSkeleton(digestValue: string): string {
  return (
    `<Signature xmlns="${XMLDSIG_NS}"><SignedInfo>` +
    `<CanonicalizationMethod Algorithm="${C14N}" />` +
    `<SignatureMethod Algorithm="${RSA_SHA256}" />` +
    `<Reference URI=""><Transforms><Transform Algorithm="${ENVELOPED_SIGNATURE}" /></Transforms>` +
    `<DigestMethod Algorithm="${SHA256}" /><DigestValue>${digestValue}</DigestValue></Reference>` +
    `</SignedInfo></Signature>`
  );
}

/** Parses `xml` (one element) into `document` and appends it to `parent`. */
function appendParsed(document: Document, parent: Element, xml: string): Element {
  const element = parse(xml).documentElement!;
  return parent.appendChild(document.importNode(element, true)) as Element;
}

/** Appends an XML-DSig element, optionally with text, to `parent`. */
function appendDsig(document: Document, parent: Element, name: string, text?: string): Element {
  const element = document.createElementNS(XMLDSIG_NS, name);
  if (text !== undefined) element.appendChild(document.createTextNode(text));
  return parent.appendChild(element) as Element;
}

/** The root's own `Signature` child (an enveloped signature), if it has one. */
function findSignature(root: Element): Element | undefined {
  return Array.from(root.childNodes).find(
    (child): child is Element =>
      child.nodeType === child.ELEMENT_NODE && (child as Element).localName === 'Signature',
  );
}

/** Whether `signature`, in `signedXml`, verifies with `certificateDer` (xml-crypto). */
function signatureVerifies(signedXml: string, signature: Element, certificateDer: Buffer): boolean {
  try {
    const verifier = new SignedXml({
      publicCert: `-----BEGIN CERTIFICATE-----\n${certificateDer.toString('base64')}\n-----END CERTIFICATE-----`,
      getCertFromKeyInfo: () => null,
    });
    verifier.loadSignature(signature);
    return verifier.checkSignature(signedXml);
  } catch {
    // xml-crypto throws, rather than answering false, for most invalid signatures.
    return false;
  }
}

/**
 * Checks `signedXml` the way a receiver would, with an independent XML-DSig verifier (xml-crypto),
 * against the certificate it was meant to carry. A signature that fails here never leaves the API.
 */
function assertVerifies(signedXml: string, certificateDer: Buffer): void {
  const signature = findSignature(parse(signedXml).documentElement!);
  if (!signature || !signatureVerifies(signedXml, signature, certificateDer)) {
    throw new XmlSigningError('The signed document failed its own verification');
  }
}

/** The children of `parent` named `localName` in the XML-DSig namespace. */
const dsigChildren = (parent: Element, localName: string) =>
  Array.from(parent.getElementsByTagNameNS(XMLDSIG_NS, localName));

/**
 * The certificate (DER) that signed a document someone else sent, when its signature is DGII's —
 * one enveloped RSA-SHA256 signature over the whole document (`Reference URI=""`), carrying its
 * certificate — and it verifies with that certificate; null otherwise. It proves the document is
 * intact and was signed with that certificate's key, not whose certificate it is: DGII checks that
 * the signer may sign for the issuer when the issuer submits the document.
 */
export function verifiedSigner(signedXml: string): Buffer | null {
  let root: Element | null;
  try {
    root = parse(signedXml).documentElement;
  } catch {
    return null;
  }
  const signature = root && findSignature(root);
  if (!signature || signature.namespaceURI !== XMLDSIG_NS) return null;

  const methods = dsigChildren(signature, 'SignatureMethod');
  const references = dsigChildren(signature, 'Reference');
  const certificates = dsigChildren(signature, 'X509Certificate');
  if (
    methods.length !== 1 ||
    methods[0]!.getAttribute('Algorithm') !== RSA_SHA256 ||
    references.length !== 1 ||
    references[0]!.getAttribute('URI') !== '' ||
    certificates.length !== 1
  ) {
    return null;
  }

  const certificateDer = Buffer.from(
    (certificates[0]!.textContent ?? '').replace(/\s/g, ''),
    'base64',
  );
  return signatureVerifies(signedXml, signature, certificateDer) ? certificateDer : null;
}

/**
 * Signs `xml` as DGII requires, appending the `Signature` as the root's last child.
 * `signDigest` is called once, with the SHA-256 of the canonical `SignedInfo`.
 *
 * The signed document comes back after a UTF-8 XML declaration, without indentation (see
 * `removeInsignificantWhitespace`) and written by xmlWriter.ts: escaped per DGII's table, which
 * also makes it parse back to exactly what was signed (a carriage return in text is written
 * `&#13;`; written raw, a parser would read a line feed and the signature would break).
 */
export async function signXml(xml: string, signDigest: DigestSigner): Promise<string> {
  const document = parse(xml);
  const root = document.documentElement;
  if (!root) throw new XmlSigningError('The document has no root element');
  if (findSignature(root)) throw new XmlSigningError('The document is already signed');

  removeInsignificantWhitespace(document);
  const c14n = new C14nCanonicalization();

  // The reference is the whole document; with no signature in it yet, the enveloped-signature
  // transform leaves it unchanged.
  const digestValue = sha256Base64(c14n.process(root, {}).toString());

  const signature = appendParsed(document, root, signatureSkeleton(digestValue));
  const signedInfo = signature.firstChild as Element;
  // Inclusive C14N: SignedInfo carries every namespace in scope where it sits, e.g. the root's
  // xmlns:xsd and xmlns:xsi, sorted by prefix.
  const canonicalSignedInfo = c14n
    .process(signedInfo, {
      ancestorNamespaces: findAncestorNs(document, "/*/*[local-name()='Signature']/*[1]"),
    })
    .toString();

  const { value, certificateDer } = await signDigest(
    createHash('sha256').update(canonicalSignedInfo, 'utf8').digest(),
  );
  appendDsig(document, signature, 'SignatureValue', value.toString('base64'));
  const x509Data = appendDsig(document, appendDsig(document, signature, 'KeyInfo'), 'X509Data');
  appendDsig(document, x509Data, 'X509Certificate', certificateDer.toString('base64'));

  const signedXml = XML_DECLARATION + serializeElement(root);
  assertVerifies(signedXml, certificateDer);
  return signedXml;
}
