# Certificate custody: threat model

Implementation plan 2.1 · BILLINGSOFT_ARCHITECTURE.md §4.4 · written 2026-10-22

## What is protected

An Organization's **signing private key**. Anyone who holds it can sign e-CF that DGII accepts as
issued by that taxpayer. After cross-tenant data exposure, its leak is the worst failure this system
can have. The public certificate, its metadata and the signing audit trail are not secret, but
their integrity matters.

## How it works

```
upload  P12 + password ─► readP12 (node-forge decode) ─► PKCS#8 key ─┐
                                                                      ├─► AES-256-GCM under a fresh
        KMS GenerateDataKey(context = {organizationId, certificateId}) ┘   data key ─► Certificate.privateKey
                                                                           (ciphertext + wrapped data key)
sign    digest ─► load active Certificate (+privateKey) ─► KMS Decrypt(wrapped key, same context)
               ─► AES-GCM open ─► RSASSA-PKCS1-v1_5 over the digest ─► SigningEvent stored ─► signature
```

- **Envelope encryption.** Each certificate's key gets its own data key. The data key is stored
  only wrapped by the KMS master key (`alias/billingsoft-dev-cert-custody` in development; each
  environment has its own key, §8.4). Plaintext data keys and key bytes are zeroed after use.
- **Encryption context** `{organizationId, certificateId}`. KMS refuses to unwrap a data key under
  any other context, so an envelope copied onto another record cannot be opened there (tested).
- **Narrow interface.** The custody service (`certificateCustody.ts`) exposes only `upload()` and
  `sign(organizationId, digest, documentRef, actor)`. `sign()` returns the signature and the
  public certificate. There is no operation that returns or exports a key.
- **Tenant-bound.** Both operations run only in the tenant context of the Organization concerned.
  They refuse platform mode, so not even a BillingSoft operator can sign in an Organization's name,
  and they refuse a mismatched `organizationId`.
- **Audit.** Every `sign()` call stores a `SigningEvent`: who asked, what document, the digest,
  which certificate, and the outcome. That includes refusals (no certificate, expired, not yet
  valid) and failures. The signature is returned only after its record is stored. If the record
  cannot be stored, the signature is withheld.
- **One active certificate** per Organization, enforced by a partial unique index. Uploading a
  new one supersedes the old one **and deletes the old private key** (crypto-shredding: the record
  and its metadata remain, but nothing can open the key any more).
- **Upload checks.** The file must hold exactly one private key with its matching certificate,
  the key must be RSA (what DGII requires) of at least 2048 bits, and the certificate must be valid
  at upload time. Certificate validity is checked again on every signature.

## Where decrypted key material exists

Only in `src/modules/certificates/`, and only for the duration of one call:

| Where                                      | What                                     | Lifetime                        |
| ------------------------------------------ | ---------------------------------------- | ------------------------------- |
| `p12.ts` `readP12`                         | the PKCS#8 key from the uploaded file    | until sealed, then zeroed       |
| `certificateCustody.ts` `upload`           | the same buffer, while it is checked     | zeroed in `finally`             |
| `keyEnvelope.ts` / `dataKeys.ts`           | plaintext data keys                      | zeroed in `finally`             |
| `certificateCustody.ts` `signSha256Digest` | the opened key, as bytes and `KeyObject` | bytes zeroed; `KeyObject` to GC |

**Confirmation (plan 2.1's done criterion):** no code outside this module can reach decrypted key
material. This is enforced, not just reviewed:

- An ESLint rule (`backend/eslint.config.mjs`) forbids importing `node-forge`,
  `@aws-sdk/client-kms`, `p12.ts` or `keyEnvelope.ts` anywhere else in `src/`.
- `Certificate.privateKey` is `select: false`, so a read loads it only when it explicitly asks for
  `+privateKey`. Only `sign()` does.
- No API response includes it. The upload response carries only public details (tested).

## Threats

| #   | Threat                                                                          | Mitigation                                                                                                                                                                                                                                                                                                                                       | Residual risk                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Database, backup or log copy leaks                                              | Key only under envelope encryption; P12 and password never stored; request bodies are not logged and validation errors never echo values. Tests inspect the raw stored document.                                                                                                                                                                 | None without the KMS key as well.                                                                                                                                                                  |
| T2  | Attacker with database write moves an envelope to another Organization's record | KMS encryption context binds it to `{organizationId, certificateId}`; AES-GCM detects tampering.                                                                                                                                                                                                                                                 | They could still delete or supersede records (availability, not key exposure).                                                                                                                     |
| T3  | AWS credentials leak                                                            | The IAM user may only `GenerateDataKey` and `Decrypt` on one key. Without the database's envelopes, `Decrypt` has nothing to open.                                                                                                                                                                                                               | Credentials plus a database copy open every key. Rotate credentials on any suspicion; enable CloudTrail data events for the key and alert on `Decrypt` from unexpected sources.                    |
| T4  | **API server compromised** (RCE, dependency compromise)                         | Least-privilege IAM; keys decrypted only per call, never cached.                                                                                                                                                                                                                                                                                 | **The main residual risk.** Code running as the API can call `sign()` or decrypt keys itself. Only a remote HSM/QSCD signer would remove it (see the DigiFirma question, COMPLIANCE_CHECKLIST.md). |
| T5  | Other application code misuses a key                                            | No export operation; lint boundary; `select: false`.                                                                                                                                                                                                                                                                                             | A reviewer must reject changes that weaken the lint rule or add an export.                                                                                                                         |
| T6  | Signing for the wrong Organization                                              | `sign()` requires the matching tenant context; `Certificate` queries are tenant-scoped; platform mode is refused (tested).                                                                                                                                                                                                                       | —                                                                                                                                                                                                  |
| T7  | Authorized code signs something it should not (arbitrary digest)                | Every call is recorded with actor and document.                                                                                                                                                                                                                                                                                                  | Custody cannot see what a digest represents. Phase 2.4+ must sign only digests of documents it built and stored, and pass a real `documentRef`.                                                    |
| T8  | Audit trail erased or bypassed                                                  | Signature withheld unless its record is stored; records are append-only by convention.                                                                                                                                                                                                                                                           | A database administrator can delete records. CloudTrail's independent log of KMS `Decrypt` (one per signature) is a cross-check.                                                                   |
| T9  | Malicious upload exhausts CPU (huge PBKDF iteration counts) or memory           | Only signed-in users with `billing.certificates.manage`; 48 KiB file limit; global rate limit. **Since 10.1 the file is decoded in a worker thread** with a 10-second limit and 128 MB of memory (`p12.ts`): a file that overruns either is refused ("tardó demasiado") and the worker is terminated, so the API's event loop is never occupied. | A hostile file still costs up to 10 s of one worker thread's CPU per request, bounded by the rate limit and the permission.                                                                        |
| T10 | Key bytes left in process memory                                                | Buffers zeroed after use.                                                                                                                                                                                                                                                                                                                        | JS strings (forge's intermediate decoding, the password) and OpenSSL `KeyObject`s cannot be zeroed and live until garbage collection. Never enable heap snapshots or core dumps in production.     |
| T11 | node-forge vulnerabilities                                                      | Used only to decode PKCS#12, confined to `p12.ts` by lint. Signing and verification use Node's crypto. Advisory GHSA-86w9-cpqp-85rv (RSA signature _verification_) does not apply.                                                                                                                                                               | Watch new forge advisories that affect PKCS#12/ASN.1 decoding.                                                                                                                                     |
| T12 | Expired or replaced certificate keeps signing                                   | Validity checked at upload and on each signature; replaced keys deleted.                                                                                                                                                                                                                                                                         | A signature racing an upload may use the just-replaced (still valid) key, a window of milliseconds.                                                                                                |
| T13 | KMS outage                                                                      | Recorded as a `failed` signing event and surfaced as an error.                                                                                                                                                                                                                                                                                   | Signing is unavailable meanwhile; contingency handling is Phase 9.                                                                                                                                 |

## Open items

1. **Certificate–Organization identity** — decided 2026-12-03: not BillingSoft's check. DGII itself
   verifies that the sworn declaration of the certification is signed by the RNC's registered
   representative and links people to the RNC in its Oficina Virtual, and DigiFirma issues the
   certificate to a person rather than to the RNC, so a check here would second-guess DGII with
   less information. A certificate that does not belong to the taxpayer fails at DGII, not silently.
2. **Regulatory basis for holding client certificates.** DGII's guidance expects a provider that
   holds clients' certificates to either sign inside an INDOTEL-authorized CA's infrastructure or
   hold INDOTEL's "Gestión de Datos de Creación de Firmas en Nombre del Firmante" authorization.
   This must be resolved before L4 takes third-party clients. Holding BillingSoft's **own** certificate is not affected.
3. **CloudTrail data events and alerting** on the custody key, per environment (T3, T8).
4. **Expiry warnings** (§4.4): the dashboard warns from 30 days ahead (plan 6.3); since 10.1 users
   who manage the certificate are also e-mailed at 60, 30, 14, 7 and 1 days before expiry and once
   when it has expired (`expiryWarnings.ts`, a job every 6 hours); operator alerts arrive with 12.1.

## Decisions recorded in 10.1

- **Data keys are per certificate, hence per Organization.** Each upload gets a fresh data key,
  wrapped by KMS under the context `{organizationId, certificateId}`; an Organization's keys are
  never shared with another's, and a copied envelope does not open elsewhere (tested, with two
  Organizations signing independently). A separate KMS master key per Organization was considered
  and rejected: the context already makes unwrapping Organization-specific, and a key per client
  would multiply cost and operational surface without narrowing what a compromised API can do (T4).
- **Two-step verification is not made mandatory for `billing.certificates.manage`** (Locked-in
  Decision #13: optional for everyone). A user cannot read a key back, and DGII only accepts a
  certificate registered for the taxpayer, so replacing the certificate with a hostile one yields
  documents DGII refuses rather than forged ones. What is added instead: every upload is
  audit-logged (`certificate.uploaded`, with the certificate's thumbprint), and every signing is
  already logged. Revisit if L4's legal review (item 2) or a client contract requires it.

## Decisions recorded for the embeddable component and the API (2026-12-03)

BILLINGSOFT_ARCHITECTURE.md §6.5. The upload can now arrive through two more front doors: `POST
/v1/certificate` (a partner's API key, acting for a customer) and `POST /api/embed/certificates`
(a short-lived embed-session token, from the customer's browser inside the partner's page). Neither
changes how the key is handled: both call the same `custody.upload()`, so every check, the envelope
encryption and the audit above apply unchanged.

| #   | Threat                                                           | Mitigation                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T14 | The `.p12` or its password is exposed on the way in              | TLS; bodies are never logged and validation errors never echo values (tested through both new doors). From the embedded page they go from the customer's browser to BillingSoft, not through the partner.                            |
| T15 | An embed URL or token is stolen                                  | The URL's secret is in the fragment (no logs, no `Referer`), hashed at rest, single-use and 10 minutes, and exchangeable only from the pinned origin. The token is hashed at rest, in memory only, idle 30 minutes, 8 hours at most. |
| T16 | Another site frames the page to trick a customer (clickjacking)  | `frame-ancestors` names only the session's origin; every other page is `'none'`. The origin claim in the URL asks for a policy and grants nothing: the API refuses to start the session from any other origin.                       |
| T17 | A revoked partner key, or a customer that left, keeps a session  | Every request re-verifies the key (active, plan with API access) and the partner↔customer relationship; revoking the key ends its sessions at once (tested).                                                                         |
| T18 | A session reaches another customer, or more than it was made for | The token resolves to one Organization and runs in its tenant context; `components` are enforced per route; only the certificate and the automated certification are mounted under `/api/embed`.                                     |
| T19 | A partner's staff act for a customer without a trace             | Sessions and uploads are audited in the customer's trail under the partner's key, with the person the partner named.                                                                                                                 |
