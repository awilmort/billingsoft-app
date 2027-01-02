# BillingSoft

DGII e-CF (electronic invoicing) platform for the Dominican Republic: a Next.js frontend
(`frontend/`), an Express API (`backend/`) and the contracts they share (`shared/`), in one npm
workspace. Separate repo, domain, database and hosting from every other project.

Start with `BILLINGSOFT_ARCHITECTURE.md` (design) and `BILLINGSOFT_IMPLEMENTATION_PLAN.md` (phases);
both are kept out of version control. Engineering rules are in `AGENTS.md`; brand and design tokens
in `brand/BRAND.md`.

## One frontend, three surfaces

| Host                    | Surface                                                | Code                      |
| ----------------------- | ------------------------------------------------------ | ------------------------- |
| `billingsoft.net`       | Public marketing site (indexed)                        | `frontend/app/marketing/` |
| `app.billingsoft.net`   | Organization dashboard                                 | `frontend/app/tenant/`    |
| `admin.billingsoft.net` | BillingSoft's superadmin console                       | `frontend/app/platform/`  |
| `api.billingsoft.net`   | Integrator API (`/v1`) and DGII peer endpoints (`/fe`) | `backend/`                |

`frontend/proxy.ts` picks the surface from the request's host. The browser never calls the API
directly: `/api/*` on every surface's host is forwarded to Render by `proxy.ts`, which adds the edge
secret the API requires. The two signed-in surfaces get a nonce-based Content-Security-Policy from
there too.

The marketing site is static and bilingual: Spanish at the root (`/precios`), English under `/en`
(`/en/precios`). The signed-in surfaces remember the language chosen in their top bar (a cookie).

## Local setup

Prerequisites: Node 22 (`.nvmrc`), Docker, and credentials for a development AWS KMS key: the API
encrypts signing certificates' private keys with it and refuses to start without `AWS_REGION`,
`KMS_KEY_ID`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in `backend/.env` (an IAM user allowed
only `kms:GenerateDataKey` and `kms:Decrypt` on that key; `COMPLIANCE_CHECKLIST.md` #19).

```sh
npm install                                        # also installs the git pre-commit hook
cp backend/.env.example backend/.env && cp frontend/.env.example frontend/.env.local
npm run dev:up                                     # MongoDB (single-node replica set)
npm run dev                                        # API on :4000, web app on :3000
```

Then open:

- http://localhost:3000 — marketing
- http://app.localhost:3000 — dashboard
- http://admin.localhost:3000 — admin console

There is no public registration. Organizations and their first admin are created from the admin
console, which needs a platform operator first (see [First platform operator](#first-platform-operator)):

```sh
npm run platform:bootstrap -- --email ops@example.com --name "Su nombre"
```

Then sign in at http://admin.localhost:3000 with the password it prints, and create an
Organization: its admin receives a link to choose a password (locally, in the API log) and can then
sign in to the dashboard. For a quick dashboard user without an Organization, `npm run dev:user`
still works:

```sh
npm run dev:user -- --email ana@example.com --password 'una contraseña larga' --name Ana
```

Locally, emails (password reset, email verification) are not sent: the API writes them, links
included, to its log (`EMAIL_TRANSPORT=log`).

Browsers resolve `*.localhost` to your machine; no hosts-file changes needed. The dashboard and
admin pages show the live API, database and DGII-environment status. `npm run dev:down` stops
MongoDB (data is kept in a Docker volume).

## Scripts

Run from the repository root.

| Script                                                                                       | What it does                                                 |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `npm run dev:up` / `npm run dev:down`                                                        | Start / stop local MongoDB                                   |
| `npm run dev`                                                                                | Run the API and the web app in watch mode                    |
| `npm run format:check` · `npm run typecheck` · `npm run lint` · `npm test` · `npm run build` | The CI gates; all must pass before merging                   |
| `npm run format`                                                                             | Format with Prettier                                         |
| `npm run dev:user -- --email … --password …`                                                 | **Dev only.** Create a dashboard user, or reset its password |
| `npm run platform:bootstrap -- --email … --name …`                                           | **One-time.** Create the first platform operator             |

## Deployment

Pushing to `main` deploys both halves once the hosts are connected to this GitHub repository:

- **Backend → Render**, from `render.yaml` (Blueprint): root directory `backend`, health check
  `/api/health`. `MONGODB_URI` is entered in Render, never committed.
- **Frontend → Vercel**: import the repository with root directory `frontend` (framework: Next.js).
  Environment variables: `API_ORIGIN` (the Render service URL), `EDGE_SECRET` (same value as on
  Render), `MARKETING_ORIGIN`, `APP_ORIGIN`, `ADMIN_ORIGIN`. Domains: `billingsoft.net`, `www.billingsoft.net` (redirect to apex),
  `app.billingsoft.net`, `admin.billingsoft.net`, all on the same project.

Step-by-step setup (Atlas, Render, Vercel, DNS) is in `BILLINGSOFT_ARCHITECTURE.md` §8.

### First platform operator

Platform operators (the admin console) have no default credential and no sign-up. The first one is
created once, by a command that refuses to run when any operator exists:

1. Locally: `npm run platform:bootstrap -- --email … --name …`. In production, from the Render
   service's shell: `node dist/bootstrap-platform.js --email … --name …` (the environment is already
   there).
2. It prints a generated password, **once**. Keep it in a password manager.

### Signing certificate

An Organization's signing certificate (the `.p12`/`.pfx` from its CA) is uploaded from the
dashboard's _Certificado_ page, by a user with `billing.certificates.manage`: choose the file, type
its password and submit. The page shows the active certificate and whether it is valid, expiring
within 30 days or expired; the certificates it replaced; and the signing log, every request to sign
with the Organization's key and who or what made it. While the Organization has no usable
certificate, or it expires within 30 days, every dashboard page tells the users who can fix it.

Only the public certificate is stored in the clear. The private key is stored under envelope
encryption with the KMS key, the file and its password are never stored, and the key can only be
used through the custody service's `sign()`, which records every call. The design, and what it does
and does not protect against, is in `backend/src/modules/certificates/THREAT_MODEL.md`. A new upload
replaces the active certificate (the page asks to confirm), and the replaced certificate's private
key is deleted.

To confirm DGII accepts BillingSoft's signature with that certificate, sign a fresh semilla from
`DGII_ENVIRONMENT` and exchange it for a DGII token (on Render: `node dist/dgii-check-signature.js`):

```sh
npm run dgii:check-signature -- --rnc 131234567
```

It prints DGII's verdict, never the token, and the signing is recorded in the Organization's
signing log. How the signature format was verified: `backend/src/modules/dgii/XMLDSIG_VERIFICATION.md`.

To check e-CF signing with that certificate without sending anything to DGII, sign a sample of each
of DGII's ten document types, validate them against DGII's XSDs and verify their signatures (local
only; it uses dev dependencies). `--out` keeps the signed files:

```sh
npm run ecf:check-signing -- --rnc 131234567 --out ./signed
```

The e-CF issuer certification wizard (dashboard → Certificación, permission
`billing.certification.manage`) walks an Organization through DGII's process for authorizing it to
issue e-CF (implementation plan 10.4): it signs the files DGII's portal generates (the application,
the sworn declaration) with the Organization's certificate, builds, signs and sends DGII's two test
data sets (Excel files) to `certecf` one step at a time, generates and sends the simulation's
documents (each type issued with the buyer and lines of DGII's data set, counted from the
Organization's own documents), and tells it what only it can do in DGII's portal. Starting it moves
the Organization to `certecf` (`Organization.ambiente`): its documents go to the DGII environment
they were issued for.

DGII's XSDs are not read at run time: the structure the data sets are converted with is kept in
`backend/src/modules/certification/dgiiSchemaTrees.json` (a test fails when it falls behind the
schemas in `backend/test/fixtures/dgii-xsd`). After DGII publishes new schemas:

```sh
npm run schemas:generate --workspace backend
```

### DGII

The API talks to the DGII environment in `DGII_ENVIRONMENT`, each Organization with its own DGII
session (one token per Organization, from its own certificate:
`backend/src/modules/dgii/DGII_SESSIONS.md`). Three background jobs run in the API process: one polls
DGII for the verdict of submitted e-CFs, one delivers commercial approvals (below) that are due
another attempt, and one refreshes the cache of DGII's issuer directory every 12 hours with the
session of the Organization whose RNC is `DGII_DIRECTORY_RNC` (BillingSoft's own). Without that
setting the directory is not refreshed.

To exercise it against DGII for real, with an Organization's uploaded certificate (local only; on
`testecf` nothing has fiscal effect). `submit` issues a sample document of any type (its e-NCF from
the Organization's range, recording part of DGII's `testecf` range the first time) and sends it. A
note (33, 34) modifies a document submitted before: `--references` its e-NCF:

```sh
npm run dgii:testecf -- --rnc 131234567 submit --type 31                 # submits, then polls to DGII's verdict
npm run dgii:testecf -- --rnc 131234567 submit --type 32                 # under DOP 250,000: sent as its summary (RFCE)
npm run dgii:testecf -- --rnc 131234567 submit --type 32 --total 300000  # from DOP 250,000: sent in full
npm run dgii:testecf -- --rnc 131234567 submit --type 34 --references E310000000123  # a credit note on it
npm run dgii:testecf -- --rnc 131234567 submit --type 47                 # any of 41, 43, 44, 45, 46, 47
npm run dgii:testecf -- --rnc 131234567 annul --type 31 --from 9000000 --to 9000009  # cancels unused e-NCFs (ANECF)
npm run dgii:testecf -- --rnc 131234567 trackids --encf E310000000123
npm run dgii:testecf -- --rnc 131234567 estado --encf E310000000123
npm run dgii:testecf -- --rnc 131234567 directory                        # refreshes the directory cache
```

### Issuing from the dashboard

An Organization issues type 31 and 32 invoices from the dashboard (`app.`), once it has:

1. **Its address**, which DGII requires on every e-CF: asked for when an operator provisions it,
   and editable in the admin console (Organizations provisioned before cannot issue until it is
   set).
2. **Its signing certificate** (above).
3. **The e-NCF ranges DGII authorized it**, recorded under _Secuencias_ (permission
   `billing.sequences.manage`). In `testecf` every enabled taxpayer has 1–10,000,000 of each type
   (type 32: 1–50,000,000), expiring 31-12-2028 except types 32 and 34, which never expire.
4. **Its customers**, under _Clientes_; a credit-fiscal invoice (31) needs one with an RNC.

_Comprobantes → Nueva factura_ issues the invoice dated today, signs it and sends it to DGII; its
page shows DGII's answer as it comes, the printed representation (PDF, with DGII's QR code) and the
signed XML. When DGII cannot be reached, the invoice stays signed and its page offers to send it
again.

### Documents other issuers send

Every Organization registers the same peer URLs in DGII's directory, served by the API itself on
`api.billingsoft.net` (not through the frontend, and without its edge secret):

- `https://api.billingsoft.net/fe/recepcion/api/ecf` — e-CFs issued to an Organization, routed by
  the buyer's RNC and answered with an acknowledgment (ARECF) signed with that Organization's
  certificate. A buyer with no usable certificate cannot acknowledge, so the API answers 503 and the
  issuer sends again later.
- `https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf` — a buyer's commercial approval or
  rejection of a document an Organization issued, shown on that document's page.

BillingSoft does not offer DGII's optional peer authentication service: leave that URL empty when
registering. Received documents appear under _Recibidos_ (permission `billing.received.view`), where
a user with `billing.received.decide` approves or rejects each one, once. The decision is signed
with the Organization's certificate and sent to DGII and to the issuer; a delivery that fails is
tried again for 72 hours, and then offers "Reintentar".

### Two-step verification

Optional for everyone — dashboard users and platform operators. Each account turns it on from its
Security page (scan a QR code with an authenticator app, confirm one code) and off with its current
password; from then on, signing in asks for the app's code after the password. Secrets are stored
encrypted with `TOTP_ENCRYPTION_KEY`: rotating that key means everyone who turned it on must set it
up again.

### Billing

The console's _Facturación_ page shows what every Organization is charged and has paid, edits the
plans' prices (they reach new subscriptions only) and sets how BillingSoft invoices; payments are
recorded by hand or, once `HANDYPAY_ENABLED` is on, collected by card through HandyPay: an Organization
BillingSoft charges directly pays **in advance**, on the day it subscribed, every month or year (no proration),
and buys extra transactions in packs paid first; with `SUBSCRIPTION_ENFORCEMENT=true` it cannot issue without a trial or
a paid term, nor beyond the transactions it has. Each payment issues an e-CF from the Organization whose RNC is
`DGII_DIRECTORY_RNC`. Plan and decisions: `docs/HANDYPAY_INTEGRATION_PLAN.md` §0. Monthly arrears charges (partners, custom plans, Organizations billed by hand) and receipts run in the API process when
`BILLING_AUTORUN` is on (default: production only). Design: `BILLINGSOFT_ARCHITECTURE.md` §4.6. Going
live, step by step (migrations, `npm run billing:mark-existing-manual` for the customers already billed monthly, HandyPay,
Render): `docs/HANDYPAY_GO_LIVE.md`. The console's _Facturación → Diagnóstico_ tab checks that HandyPay and BillingSoft
agree and exports a report with no secrets or personal data.

### Operations: monitoring and incidents

In production the API probes itself and DGII every minute and looks across the Organizations every 15
minutes (e-NCF ranges, certificates, webhooks), and e-mails `OPERATIONS_ALERT_EMAIL` when something
needs an operator. A customer's own ranges or certificate running out is told to the customer, or to
its partner by webhook, and only listed on the console. The admin console's _Monitoreo_ page shows the alerts, services, the month's
availability against the 99.5% commitment and the API's traffic. What is watched, the thresholds and
what this cannot see (the API or MongoDB being down needs an external uptime monitor):
`backend/src/modules/monitoring/MONITORING.md`. When something goes wrong:
`INCIDENT_RESPONSE_POLICY.md`.

## Git

Work on branches and merge through pull requests; `.github/workflows/ci.yml` runs the gates. The
pre-commit hook (`scripts/pre-commit.mjs`) refuses environment files (`.env*`; `.env.example` is
allowed), certificates and private keys (`.p12`, `.pfx`, `.pem`, `.key`, `.crt`, `.cer`) and
access-key CSVs. **A client's signing certificate never enters this repository.**
