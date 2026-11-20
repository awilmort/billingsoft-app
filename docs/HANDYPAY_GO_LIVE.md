# Taking card billing to production: runbook

What to do, in order, to put the HandyPay card billing (subscriptions, transaction packs, refunds,
the diagnostics tab) live. Written 2026-11-19, after the sandbox tests. Nothing here needs a secret
pasted anywhere but Render, the HandyPay portal and your own terminal.

Rollback at any point before step 9: `HANDYPAY_ENABLED=false` on Render. Payments and e-CF already
recorded are untouched.

## What this release changes (so you know what to watch)

- Organizations on Esencial, Pro or Max that are **not** billed by hand are now charged **in advance,
  by card** (HandyPay). The monthly in-arrears run **skips them**. That is why step 4 exists.
- Two flags: `HANDYPAY_ENABLED` (checkout, webhook, jobs) and `SUBSCRIPTION_ENFORCEMENT` (blocking an
  Organization with no paid term or trial). Both ship `false`.
- New collections (`collectionmandates`, `providerevents`, `packorders`, `termsacceptances`,
  `pricechanges`) are created by themselves. The `billingcharges` unique index changed and **does
  not** update by itself: step 3.
- Renewals arrive from HandyPay as `customer.subscription.updated` (no `invoice.paid`); the code
  reads them from there.
- Console → Facturación → **Diagnóstico**: checks, event log, per-Organization comparison with
  HandyPay, and a copyable report with no secrets or personal data.

## Before touching anything

1. **MongoDB Atlas: take a snapshot** (Backup → Take snapshot now). Every step below can be undone
   with it.
2. **Do not commit `backend/handypay-test.txt`** (a scratch file of event shapes). Delete it or keep it
   untracked.
3. `render.yaml` sets `HANDYPAY_ENABLED` and `SUBSCRIPTION_ENFORCEMENT` to `'false'`. If the service is
   managed by the Blueprint, a later sync **writes those values back**. When you turn a flag on in the
   Render dashboard, change the same value in `render.yaml` in the same commit, or the next deploy
   silently turns it off.

## Step 1: Deploy the code (everything still off)

1. Commit (in the groups you like) and push to `main`. Render builds the API (`autoDeploy`), Vercel
   builds the frontend. No new Vercel variable is needed.
2. Wait for the Render deploy to be **Live** and `GET https://api.billingsoft.net/api/health` to answer.
3. Nothing changes for customers yet: HandyPay is off and nobody is blocked.

## Step 2: Check what the Render environment already has

Dashboard → billingsoft-api → Environment. Must be present (values are yours, never pasted in chat):

| Variable                            | Needed value                                                                                                                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DGII_DIRECTORY_RNC`                | BillingSoft's own RNC: the Organization that issues its e-CF                                                                                                                                                                                     |
| `OPERATIONS_ALERT_EMAIL`            | An inbox someone reads (the server refuses to start in production without it)                                                                                                                                                                    |
| `EMAIL_TRANSPORT`, `RESEND_API_KEY` | Already `resend`                                                                                                                                                                                                                                 |
| `DGII_ENVIRONMENT`                  | `render.yaml` says `testecf`. It only picks the environment of the shared DGII directory cache, not the one the e-CF are issued in (that is each Organization's `ambiente`). Set it to `ecf` if you want the directory refreshed from production |
| `BILLING_ISSUER_ANY_ENVIRONMENT`    | **Absent.** The server refuses to start with it in production                                                                                                                                                                                    |

## Step 3: Migrations (from the Render **Shell** tab, which already has the production variables)

The scripts are idempotent; each of the dry-run ones lists what it would do and writes nothing.

```
cd backend    # if the shell does not start there
npm run billing:migrate-indexes
```

- Marks the existing charges `kind: monthly`, drops the old uniqueness rule and builds the new one.
  Without it, a pack paid in the month of a subscription fails with a duplicate-key error.
- Prints each step. Run it once; running it again does nothing.

```
npm run plans:migrate-partners              # dry run: lists the Organizations that carry the old partner flag
npm run plans:migrate-partners -- --apply   # only if it listed any
```

- Moves them to the Partner plan and removes the flag. Do it **right after the deploy is live**: until
  it runs, those partners lose what a partner can do.

```
npm run plans:migrate-legacy                # dry run: Organizations whose plan predates the catalog
npm run plans:snapshot-contracts            # dry run: Organizations without a price contract
```

- Apply (`-- --apply`) only the ones that list something. `snapshot-contracts` freezes each
  Organization's current price, so a price change later does not reach it by surprise.

## Step 4: Keep the customers you already bill (this is the one that loses money if skipped)

```
npm run billing:mark-existing-manual
```

Dry run. It prints three lists:

- **Billed monthly before**: will be marked "billed by hand" (their monthly charge continues exactly as
  before).
- **On a running trial**: left alone; they subscribe by card when it ends.
- **Never billed, no trial** (old tests, internal ones): left alone. Decide each, then pass
  `--include-unbilled` to mark them too.

Then:

```
npm run billing:mark-existing-manual -- --apply --except <RNC-of-the-Organization-you-will-test-with>
```

`--except` takes a comma-separated list of RNCs. The Organization you use for the real-card test
(step 8) must **not** be marked, or card billing is never offered to it. Afterwards, check a few in
the console → Facturación → Organizaciones: the badge **"A mano"** shows (the setting is "Cobrar a mano").

## Step 5: BillingSoft console settings (admin.billingsoft.net → Facturación)

1. **Configuración**
   - Impuesto de los cobros: **Exento**. The new default only applies to a database with no settings yet;
     yours has its own value saved, so set it. (Software services are ITBIS-exempt.)
   - Cargo del procesador: **% and fixed RD$** from your HandyPay tier. The customer pays this, as a line
     of the charge and of the e-CF. The fixed part is US$0.40 in pesos: check it against today's rate.
   - Correo para avisos de e-CF: the finance inbox.
   - The issuer block (Organización emisora) says **"Lista para emitir"**. If not: the issuer Organization must be on the Partner
     plan, in `ecf`, with an active certificate and production sequences for **E31** (payment) **and
     E34** (credit note on a refund).
2. **Planes y precios**: prices as you want them for customers. Cambios de precio is for existing
   subscribers, nothing to do now.
3. Terms of service: the text is new (`TERMS_VERSION`): each Organization is asked to accept it. Have
   whoever signs off on legal text read `frontend/content/legal/terms.ts` first.

## Step 6: HandyPay portal (merchant.handypay.me)

1. **Account**: business verification done, Dominican bank account for payouts, first payout date known.
2. **Branding**: logo, colors, support contact, and the **statement descriptor** (e.g. `BILLINGSOFT`,
   max 22 characters) so the customer recognizes the charge and does not dispute it.
3. **API keys**: create the **live** key (`hp_live_…`). Never paste it in chat.
4. **The account is shared with Pilloto** (see "Sharing the account with Pilloto" below): give Pilloto its
   **own** live key and its **own** webhook endpoint, never BillingSoft's.
5. Send HandyPay support the questions at the end of this file. Do it today: the answers do not block the
   pilot but you want them before real customers.

## Sharing the account with Pilloto

HandyPay webhook endpoints belong to the merchant account, not to an API key, and offer no filter other
than the list of event types (checked against HandyPay's OpenAPI contract, 2026-11-19). So **BillingSoft's
endpoint receives Pilloto's events too**, and Pilloto's receives BillingSoft's. A separate key does not
change that, but it is still worth having (rotate or revoke one without touching the other).

What BillingSoft does about it: every checkout it creates carries `metadata.source = "billingsoft"`, and
an event is acted on only when it is **provably ours**: that tag (on the event, or on the subscription
HandyPay says it belongs to), or something BillingSoft's own database already holds (a checkout session,
a subscription, a pack order, a charge). Everything else is stored as **ignorado, "No es de BillingSoft"**:
no payment, no wait, no alert. Diagnóstico shows how many in an informational line ("evento(s) de otro
producto ignorados") and they do not count as BillingSoft's own traffic.

- **Pilloto does not need to tag anything for this to work.** It only has to keep its own endpoint and
  secret. It should apply the same rule on its side (tag its objects, ignore what is not tagged).
- **A HandyPay outage never makes BillingSoft discard a payment.** When the subscription behind an invoice
  cannot be looked up (timeout, 5xx), the event is retried; it is set aside only when HandyPay answers and
  the subscription is not ours. A subscription HandyPay answers 404 for waits, as before.
- **Disputes and refunds** for a payment BillingSoft never recorded are ignored too (they used to alert).
  A dispute of one of our own payments still alerts. HandyPay also reports disputes in its portal and by
  email to the merchant, so a dispute is never visible only here.
- **Do not register Pilloto's endpoint on BillingSoft's URL**: two endpoints on one URL deliver every event
  twice (`handypay:register-webhook` already refuses a duplicate URL).
- **Money**: both products settle into one HandyPay balance and one payout. Reconcile by `source`; fees and
  payout dates are the account's, not per product.
- **Statement descriptor**: it is set on the account (step 6.2), so Pilloto's customers will see
  `BILLINGSOFT` on their card statement unless HandyPay can set one per product: ask (below).

## Step 7: Switch HandyPay on in Render

1. In **your own terminal** (nothing sensitive goes through a chat):
   ```
   cd backend
   HANDYPAY_API_KEY=hp_live_… npm run handypay:register-webhook -- --url https://api.billingsoft.net/integrations/handypay/webhook
   ```
   The signing secret is shown **once**. Copy it straight into Render.
2. Render → Environment:
   - `HANDYPAY_API_KEY` = the live key
   - `HANDYPAY_WEBHOOK_SECRET` = the secret from the command above
   - `HANDYPAY_ENABLED` = `true`
   - `SUBSCRIPTION_ENFORCEMENT` stays `false`
3. Save: Render redeploys. The server refuses to start with a test key, or a live key outside production.
4. In the HandyPay portal check the endpoint is **active** and subscribed to `checkout.session.completed`,
   `customer.subscription.created/updated/deleted`, `invoice.paid`, `invoice.payment_failed`,
   `charge.refunded` and the two `charge.dispute.*` events. The script subscribes all of them;
   `customer.subscription.updated` is the one renewals depend on.
5. Console → Facturación → **Diagnóstico** → _Ejecutar verificaciones_: everything under Configuración
   and Webhook should be **Correcto**. Fix what is not before going on.

## Step 8: The real-card pilot (you, with a real card)

Use an Organization that is **not** marked manual (step 4's `--except`). It must have a real RNC: the
e-CF issued for each payment is a **real fiscal document** sent to DGII.

1. As that Organization: Suscripción → pick the cheapest plan → accept the terms → pay with a real card.
2. Diagnóstico → _Ejecutar verificaciones_, then **Suscripciones con tarjeta → Inspeccionar**: BillingSoft
   and HandyPay must agree (status, amount, renewal date); the charge shows its payment and e-CF.
3. Confirm in HandyPay: where the payment appears, its fee, and when it is paid out.
4. Buy the smallest transaction pack (20): credited within seconds; e-CF issued.
5. **Refund the pack** from the HandyPay portal: the console shows the payment reversed, the E34 credit
   note, the pack taken back and the charge "Reembolsado".
6. **Subscription refunds are not possible through HandyPay's portal or API.** Per policy there are none
   (cancellation keeps access to the end of the paid term). If you ever need one, ask HandyPay; then
   reverse the payment in the console.
7. Cancel the subscription: access stays until the paid term ends, then it blocks with no grace.
8. Renewal: the first real one happens a month later. The check **Ninguna renovación se ha perdido**
   turns red if one is missed; Inspeccionar says why.
9. When something does not look right: Diagnóstico → **Copiar informe para soporte** and bring it here.

## Step 9: Turn on blocking (later, when step 8 is done and existing customers are settled)

1. Diagnóstico shows no **Falla**.
2. Render: `SUBSCRIPTION_ENFORCEMENT=true` (and change it in `render.yaml` too).
3. From then on an Organization with no paid term and no trial cannot issue. Trial Organizations still
   work until their trial ends; "billed by hand" ones are never blocked.

## Questions for HandyPay support (copy as is)

1. Where do subscription payments appear in the merchant portal? Pack payments show in Transactions;
   subscription payments (invoices `in_…`, hosted on the platform) do not.
2. How are subscription payments paid out and reconciled, and what fees apply?
3. Can a subscription payment be refunded, through the portal or the API? A refund by checkout session
   returned 404 `payment_not_found`.
4. Do you send `invoice.paid` and `invoice.payment_failed` for subscription renewals? We only receive
   `customer.subscription.updated`.
5. Retry schedule for a declined renewal, the statuses it passes through and when it is canceled.
6. Can events be listed or redelivered?
7. The account is shared by two products with their own API keys. Is a webhook endpoint delivered the
   events of **every** key of the merchant, or only of the key that registered it? Can an endpoint be
   limited to a key or to metadata?
8. Can the statement descriptor and branding be set per product, key or checkout, instead of per account?

## What I could not verify before this runbook

- A renewal of a real BillingSoft subscription (the earliest is a month after the first real payment).
- What HandyPay sends when a renewal is declined.
- The refund of a subscription payment (HandyPay does not offer it).
- The behavior of live mode: everything above was run in the sandbox.
