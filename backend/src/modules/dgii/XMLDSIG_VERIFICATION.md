# XML signature: verification record

Implementation plan 2.2 (signature format verification gate) · BILLINGSOFT_ARCHITECTURE.md §3.3 ·
2026-10-22

## Result

BillingSoft's signer (`xmlSignature.ts`) produces **byte-identical signatures** to DGII's own
published Java signing sample, run on the JDK's standard XML-DSig implementation. This holds for a
live `testecf` semilla and an e-CF-shaped document. The assumed format is confirmed, with one
correction: the "custom namespace ordering" is not custom (see below).

**Still to do:** DGII's live acceptance of a signature made with BillingSoft's own certificate. DGII
checks the certificate before the signature, so only a certificate from an authorized CA can get
this far. See [DGII acceptance](#dgii-acceptance).

## What DGII specifies

Source: **"Firmado de Comprobantes Fiscales Electrónicos (e-CF)"**, DGII, March 2023: 18 pages with
sample code in C#, VB.NET, TypeScript, Java and PHP (dgii.gov.do → Documentación sobre e-CF →
Instructivos → "Firmado de e-CF.pdf"). The copy read was fetched 2026-10-22, SHA-256 `bb32bb04c170ac3e954166414dae583b28c4e3314578acdd532d15119d04b98e`. It was
read page by page, as images, not by text extraction.

| Aspect             | Assumed in §3.3 (reverse-engineered)           | DGII's text and samples                                                                                                                                 | Verified                         |
| ------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Signature type     | Enveloped XML-DSig, not XAdES                  | Enveloped W3C XML-DSig (refers to xmldsig-core); `Signature` appended as the root's last child; no XAdES anywhere                                       | ✅                               |
| Reference          | —                                              | `Reference URI=""` (the whole document), one transform: `enveloped-signature`                                                                           | ✅                               |
| Canonicalization   | Plain C14N, not exclusive                      | `REC-xml-c14n-20010315`: Java `CanonicalizationMethod.INCLUSIVE`, PHP `C14N(false, false)`, without comments                                            | ✅                               |
| Algorithms         | RSA-SHA256                                     | `xmldsig-more#rsa-sha256` and `xmlenc#sha256`, "obligatorio"                                                                                            | ✅                               |
| `KeyInfo`          | —                                              | `X509Data/X509Certificate` only; the PHP notes say to drop `KeyValue`/`RSAKeyValue`                                                                     | ✅                               |
| Whitespace         | "sign without whitespace preservation"         | Every sample loads the document with `preserveWhiteSpace = false`                                                                                       | ✅                               |
| Namespace ordering | "Custom": `xmlns:xsd` must precede `xmlns:xsi` | Plain C14N: namespace declarations are sorted by prefix, and `xsd` < `xsi`. DGII's own TypeScript sample does exactly this sort (`nsListToRender.sort`) | ✅ standard C14N, nothing custom |

The ordering matters because DGII's own documents (the semilla, for one) are written by .NET with
`xmlns:xsi` _before_ `xmlns:xsd`, and inclusive C14N also carries the root's declarations into the
canonical `SignedInfo`. A canonicalizer that gets either of these wrong produces a signature DGII
rejects. That is most likely what the reverse-engineered client had to work around.

## How it was verified

1. **Reference implementation.** `test/fixtures/xmldsig/DgiiReferenceSigner.java` is DGII's Java
   sample (pp. 13–16) verbatim, except for the parser: it uses the JDK's own, with whitespace-only
   text nodes removed, in place of Oracle's `xmlparserv2` with `setPreserveWhitespace(false)`.
2. **Inputs.** `semilla.xml` is a live `testecf` semilla, byte for byte (.NET namespace order, CRLF,
   indentation). `ecf.xml` is an e-CF-shaped document with accents, `&`/`<`/`>`/quotes and the same
   namespace declarations.
3. **Comparison.** Both signers signed both inputs with the same throwaway key. RSASSA-PKCS1-v1_5 is
   deterministic: the signatures are equal if and only if the canonical `SignedInfo` (and so the
   document digest) are byte-identical. They were: digest, signature bytes, certificate bytes, and
   the canonical form of the whole signed document.
4. **Regression test.** `xmlSignature.test.ts` keeps this as a known-answer test with no private
   key in the repository. The Java-signed outputs are committed; the test checks that the digest our
   signer asks to sign is exactly the one DGII's reference signed (RSA public-key recovery of the
   reference signature) and that the documents canonicalize identically.

## Defects the verification found and fixed

Both would have passed a "signs and verifies locally" check and failed at DGII:

- **Signature children in no namespace.** `SignatureValue` and `KeyInfo` were parsed as standalone
  fragments, which put them in the empty namespace rather than XML-DSig's. xmldom's serializer hid
  this, so it was invisible in the output text. Fixed, with a dedicated test.
- **Characters that do not survive serialization.** A carriage return in text (`&#13;`) was written
  raw, then normalized to a line feed by any parser, which breaks the digest. The signer now writes
  its output with `xmlWriter.ts`, which escapes it, along with everything in DGII's escaping table
  (added in 2.3: `"`, `'`, `<`, `>`, `&`, `©`, `€`, `®` are never written literally). Escaping does not
  change the parsed document, so it does not change the signature.

Beyond that, the signer verifies its own output with an independent verifier (xml-crypto) before
returning it, so a signature that does not verify can never be sent.

## DGII sandbox probe

A semilla signed by this signer with a self-signed test certificate was sent to `testecf`'s
`validarsemilla`. DGII answered `400 "Tipo de certificado no admitido"`, and gave the same answer
for a deliberately broken signature. So DGII checks the certificate type first, and only an
authorized CA's certificate can reach its signature check.

## DGII acceptance

The final confirmation, with BillingSoft's own certificate (README, "Signing certificate"):

```sh
npm run dgii:check-signature -- --rnc <BillingSoft's RNC>
```

It signs a fresh semilla through certificate custody and exchanges it for a `testecf` token. A
token means DGII accepted the signature. A refusal prints DGII's own message. "Tipo de certificado
no admitido" or an authorization message would point at the certificate or its OFV registration
(COMPLIANCE_CHECKLIST.md #4), not at the signature format.

**Run 2026-10-22 with BillingSoft's own DigiFirma certificate: refused (HTTP 400).** DGII answered
that the certificate holder's RNC (the holder's cédula, not BillingSoft's RNC) "no está delegado
para realizar transaciones". The certificate type was accepted this time (no "Tipo de certificado
no admitido"), so DGII reached the identity check: the holder must be registered as a delegated
signer for the Organization's RNC (COMPLIANCE_CHECKLIST.md #4), which happens in DGII's Oficina
Virtual, not in code. The signature itself was not judged. Re-run the command after the
delegation.

## Rules this sets for XML generation (2.3) and signing (2.4)

- Sign through `signXml`; it appends the signature and returns the document to send. e-CFs are
  signed through `ecf/ecfSigning.ts`, which generates and signs in one step (2.4).
- What is sent is exactly what `signXml` returns: no reformatting, pretty-printing or re-encoding
  afterwards.
- Namespace declarations on the root are optional and harmless either way; the signer handles them.

## Signed e-CFs (2.4)

Generated e-CFs of types 31 and 32, signed through custody (`ecf/ecfSigning.ts`), were checked on
2026-10-22 with two independent XML-DSig verifiers and DGII's XSDs:

- **xml-crypto**, in the test suite (`ecf/ecfSigning.test.ts`): single-line and mixed-rate
  invoices of both types, and one whose text needs DGII's escaping, including a CRLF (written
  `&#13;`). Each validates against DGII's unmodified XSD as signed, verifies with the uploaded
  certificate, fails with any other certificate, and fails once an amount, the buyer or the signing
  time is changed.
- **The JDK's own XML-DSig** (`javax.xml.crypto.dsig`, DGII's Java stack): the same five documents,
  run through `test/fixtures/xmldsig/DgiiReferenceVerifier.java`. All five verified (signature value
  and reference digest), and a copy with one amount changed failed at the reference digest. Since
  the signer canonicalizes with xml-crypto, this is the check that does not share its code.

With an Organization's real certificate, `npm run ecf:check-signing -- --rnc <RNC> --out <dir>`
signs a sample of each type through custody and KMS, validates them against the XSD and verifies
them against the active certificate; the files it writes can be given to the JDK verifier:

```sh
java backend/test/fixtures/xmldsig/DgiiReferenceVerifier.java <dir>/*.xml
```

Run end to end on 2026-10-22 with BillingSoft's own certificate (uploaded from the dashboard, under
the development KMS key): all ten types (31, 32, 33, 34, 41, 43, 44, 45, 46, 47) validate against
the XSD and verify against the active certificate, and the JDK verifier reports all ten VALID
(signature value and reference digest). It was also run with a test certificate earlier: both checks
passed. Its first run also caught a generation defect the unit tests had not: DGII's schema makes
`DireccionEmisor` mandatory, which the invoice model had left optional; it is now required.

Every other type (implementation plan 5.1–5.2), checked the same way on 2026-10-22: a signed sample
of each of the ten types validates against its type's XSD as signed and verifies with xml-crypto
(`documents/issuing.test.ts`), and all ten verified with the JDK verifier above (signature value
and reference digest). `npm run ecf:check-signing` now signs all ten.
