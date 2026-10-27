# BillingSoft — Incident response policy

Implementation plan 12.2. Version 1.0, 2026-10-22. Owner: @awilmort. Review at least yearly, after
every incident and before L4 (first paying third-party clients).

DGII mandates no incident-reporting process for a PSFE (`BILLINGSOFT_ARCHITECTURE.md` §2.4, §3.8), so
this is BillingSoft's own. It covers the things that can seriously harm a client or BillingSoft:
a signing certificate or key compromised, a breach of client data, and a long outage of DGII or of
BillingSoft.

**Status of the legal review.** The policy was written against the obligations the repository
records (confidentiality of clients' fiscal data, giving DGII any information it requests, secure
storage of documents and certificates, a committed availability, liability for misuse of data
accessed; architecture §3.8) and Ley 172-13 (personal data). **The text of Ley 32-23's liability
provisions was not available to the author, so this policy has not yet been reviewed against it.**
`COMPLIANCE_CHECKLIST.md` #26 tracks that review by a Dominican lawyer, with the questions in
[Questions for counsel](#questions-for-counsel). Until it is done, treat every notification duty
below as a minimum and ask counsel before deciding not to notify.

## 1. Roles

BillingSoft is small, so a role is a hat, not a person. One person may hold several, and the
**Incident Commander always exists** (default: the owner, @awilmort; if unreachable for 30 minutes
during an incident, the next operator with platform access).

| Role               | Does                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| Incident Commander | Declares the incident and its severity, decides containment, owns communication and the review |
| Technical lead     | Investigates and executes containment and recovery                                             |
| Communications     | Writes what clients, DGII and authorities are told; keeps the incident log                     |
| Counsel (external) | Advises on notification duties and liability; engaged for every SEV1 involving data or keys    |

## 2. Severity

| Level | Meaning                                                      | Examples                                                                                                           | Acknowledge within | Updates to clients |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------ | ------------------ |
| SEV1  | Clients cannot issue, or a key or client data may be exposed | `api`/`dashboard` outage; certificate or KMS key compromise; data breach; documents signed that were not requested | 15 minutes         | every 60 minutes   |
| SEV2  | A client or a function is impaired, with a workaround        | DGII outage (contingency active); one Organization's certificate expired; webhooks failing platform-wide           | 1 hour             | every 4 hours      |
| SEV3  | Degraded, no client impact yet                               | SLA budget half used; sequence or certificate warnings; admin or marketing page down                               | next business day  | none               |

Alerts map to a level (`MONITORING.md`): `critical` alerts start as SEV1 unless the Commander
downgrades them with a reason in the log; `warning` alerts are SEV2 or SEV3. Anyone can declare an
incident from any other source (a client's report, a log line, a security researcher's e-mail).

## 3. Lifecycle

1. **Detect and declare.** Open the incident log (§7) with the time, the source and the severity.
2. **Contain** first, understand second: stop the harm with the smallest reversible action.
3. **Investigate.** What happened, since when, which Organizations, which documents. Preserve
   evidence before changing anything that holds it (§7).
4. **Eradicate and recover.** Remove the cause; restore service; verify with the same check that
   raised the alert.
5. **Communicate** on the cadence of §2, and at the end.
6. **Review** within 5 business days: blameless timeline, root cause, what worked, actions with
   owners and dates. Actions go to the repository (issues or `COMPLIANCE_CHECKLIST.md`).

## 4. Levers BillingSoft has

These exist today; the playbooks use only them.

- **Deactivate an Organization** (admin console): its users lose access on their next request and its
  API keys stop working.
- **Revoke API keys** (_Integraciones_, per Organization) and **rotate the webhook secret**.
- **Replace the certificate** (_Certificado_): the previous private key is deleted from custody.
- **Deactivate a user or membership**; a password change ends that user's other sessions.
- **The signing log** (_Certificado_ page; every signing request, who or what asked, which document)
  and the append-only audit events (certificate uploads, role and user changes, platform actions).
- **Secrets** rotated in Render/Vercel: `EDGE_SECRET`, `TOTP_ENCRYPTION_KEY` (invalidates every
  enrolled authenticator), `RESEND_API_KEY`, AWS access keys, and the KMS key's access policy.
- **Dropping the `sessions` collection** in Atlas ends every session at once (users log in again).
- **Contingency mode** (automatic offline signing; _Contingencia_ for the notified scenario).
- **Alerts and the _Monitoreo_ page** for detection and for confirming recovery.

There is **no** single "stop signing for this Organization" switch short of deactivating the
Organization or replacing its certificate, and no mass-mailing tool: client notices are sent by hand
from the support address. Build them if an exercise (§9) shows the lack costs too much time.

## 5. Playbooks

### A. A signing certificate or its key is compromised (or suspected)

_Suspected means: unexplained entries in the signing log, a client reporting documents they did not
issue, a leaked `.p12`, or unauthorized use of the KMS key._ SEV1.

1. **Contain.** Deactivate the affected Organization (or, if the KMS key is implicated, remove the
   application's `kms:Decrypt` grant in AWS, which stops every Organization's signing; this is an
   outage you accept to stop forgeries). Revoke its API keys.
2. **Revoke at the source.** Ask the certificate authority (DigiFirma for BillingSoft's own) to revoke
   the certificate, and remove the holder's delegation in the DGII Oficina Virtual where the
   Organization controls it. Without this the key stays valid elsewhere.
3. **Scope.** From the signing log and the stored documents, list every document signed in the
   exposure window and compare it with what the client says they issued. Any signed document the
   client did not request is potentially fraudulent.
4. **Recover.** The client obtains a new certificate; upload it (_Certificado_), which supersedes and
   deletes the old key. A KMS compromise: create a new key, re-encrypt (re-upload) every
   Organization's certificate under it, retire the old key after its recovery window.
5. **Notify.** The affected client(s) at once, with the list from step 3. DGII when fraudulent
   documents may have reached it (via the documents' voiding procedure: credit notes with code 1,
   range annulment for unsent numbers) and as counsel advises. Never delay the client notice for
   counsel.
6. **Review** the threat model (`backend/src/modules/certificates/THREAT_MODEL.md`) against what
   happened.

### B. Breach of client data (fiscal documents, personal data, credentials)

SEV1. Counsel is engaged from the start.

1. **Contain.** Close the path: revoke the credential or token used, patch or disable the vulnerable
   endpoint, rotate the affected secrets (§4), drop `sessions` if browser sessions may be exposed,
   revoke API keys if they may be.
2. **Preserve** logs, the database state and a copy of anything the attacker touched before cleanup.
3. **Scope.** Which Organizations, which data (fiscal documents, buyers' names and IDs, users'
   e-mails, hashed passwords, TOTP secrets — sealed with `TOTP_ENCRYPTION_KEY` — API key hashes), in
   which time window. Tenant isolation fails closed, so first establish whether the access crossed
   Organizations.
4. **Notify** affected clients without undue delay, **target within 72 hours of confirming** that
   their data was exposed, saying what happened, what data, what BillingSoft did, and what they
   should do (e.g. rotate their API keys, warn their buyers). Notify DGII (it must be given
   information it requests, and clients' fiscal data is confidential) and the data-protection
   authority or affected individuals as counsel directs under Ley 172-13.
5. **Recover and harden**, then review.

### C. Extended DGII outage

SEV2 (SEV1 for a client with a filing deadline). Detected by the `dgii` alert.

1. **Confirm** it is DGII's: the probe, DGII's portal and social channels, other providers.
2. **Documents keep being issued.** Signed documents that cannot be sent are kept and re-sent
   automatically on the 72-hour offline contingency clock (plan 9.1).
3. **Notified contingency** (the "cannot generate e-CF at all" scenario): clients declare it from
   _Contingencia_; the Commander tells them when to, and the 15/30-day regularization clocks are on
   their dashboards and in the console. DGII's own notification is a formal process each taxpayer
   makes.
4. **Communicate** at the SEV2 cadence: DGII is down, issuing continues, documents are queued, and
   what to do for paper documents.
5. **Recovery:** watch the queue drain; documents DGII refuses stay pending with the clock running:
   review each. Close the period; confirm with the contingency page.

### D. Extended BillingSoft outage

SEV1. Detected by the `api`/`dashboard` alerts, or by the external monitor (`MONITORING.md`) when the
API itself is down.

1. **Diagnose** layer by layer: Vercel (frontend), Render (API process, deploy), Atlas (database),
   AWS KMS (signing), DNS. Roll back the last deploy first if one preceded the outage.
2. **Communicate** at once (a status message on the marketing site or by e-mail): impaired, since
   when, next update time. Documents already issued are safe. Clients cannot issue while
   BillingSoft is down (it holds their certificates, and signing is its job): say so plainly and, for a
   client whose deadline is at risk, what DGII's rules allow on paper.
3. **Database loss or corruption:** restore from the Atlas continuous backup (the disaster-recovery
   drill of L2 proves this works and how long it takes). Fiscal records are append-only and retained
   10 years, so restoring is mandatory, never a re-creation.
4. **After:** every minute of failed `api` probes counts against the month's committed availability
   (99.5%); record whether it was breached, and tell affected clients if it was.

### E. A secret leaks (repository, logs, a screenshot)

SEV2, SEV1 if it is a KMS/AWS key or the edge secret. Rotate it (§4) before anything else, search the
logs for its use between leak and rotation, and treat any use as playbook B. A committed `.p12`/`.pfx`
or key is also playbook A.

### F. Suspicious issuance through an API key

SEV2. Revoke the key (the client re-issues one), check the signing log and documents for its window,
tell the client what was issued; fraudulent documents follow A.5.

## 6. Communication rules

- Say what is known, what is not, what BillingSoft is doing, and when the next update comes. Do not
  speculate on cause or promise a fix time.
- Never claim certification, or availability, BillingSoft does not have (standing rule: no unearned
  claims).
- Clients are told by e-mail to the Organization's owner and administrators; a public status message
  for platform-wide outages.
- Everything said to a client, DGII or an authority is copied to the incident log.

## 7. Records

Each incident gets a log kept outside the production systems it concerns (a private document):
timeline with timestamps and who did what, severity changes, decisions and reasons, evidence
locations, who was told what and when, and the review. Kept **at least 10 years**, the retention
BillingSoft applies to fiscal documents, because an incident may later be questioned in an audit.
Evidence copies (logs, database snapshots) are access-restricted and contain client data: handle them
as client data.

## 8. Questions for counsel

For `COMPLIANCE_CHECKLIST.md` #26 — the policy needs these answered against the text of Ley 32-23
(and Ley 172-13):

1. What liability does BillingSoft carry as a PSFE for documents signed with a client's certificate
   that the client did not authorize, and what duty of care does the law set for key custody?
2. Which events must be reported to DGII, to what deadline, and in what form? Is there any duty
   to report to another authority (data protection, INDOTEL for certificate matters)?
3. What are the sanctions and the liability for misuse of, or unauthorized access to, the data
   BillingSoft holds, and do they depend on notification speed?
4. Does the 72-hour client-notification target satisfy, or exceed, any statutory deadline?
5. What can BillingSoft promise, and not promise, in its terms about availability and about
   compensation for outages (`COMPLIANCE_CHECKLIST.md` #22)?
6. Retention of incident records: is 10 years right, and does any of it conflict with personal-data
   minimization?

## 9. Testing the policy

- **Before L4:** a tabletop exercise of playbooks A and B (a scripted scenario, walked through
  against §4's levers, timing every step), and the disaster-recovery restore of playbook D (L2).
  Anything that turned out missing (a switch, a template, a contact) becomes a build item.
- **Yearly,** and after every SEV1: repeat one playbook and update this document.
- **Contacts kept current** in the private incident log's template: operators' phones, DigiFirma,
  Render, Vercel, Atlas, AWS and Resend support, counsel, DGII's support channel.
