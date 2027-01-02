# Operations monitoring and alerting

Implementation plan 12.1. What BillingSoft's operators are told about, how, and what the system
cannot tell them.

## What is watched

| Source         | Condition                                                                                        | Severity               | Checked      |
| -------------- | ------------------------------------------------------------------------------------------------ | ---------------------- | ------------ |
| `dgii`         | DGII's authentication service (`autenticacion/semilla`) fails 3 probes in a row                  | warning                | every minute |
| `surfaces`     | `api` (dashboard host's `/api/health`: frontend → API → MongoDB) or `dashboard` fails 3 in a row | critical               | every minute |
| `surfaces`     | `admin` or `marketing` page fails 3 in a row                                                     | warning                | every minute |
| `sla`          | Month's downtime (failed `api` probes × 1 min) reaches half, then all, of the allowed budget     | warning, then critical | every minute |
| `api`          | 5% or more of the last 5 minutes' requests are 5xx (20 requests minimum)                         | critical               | every minute |
| `api`          | p95 latency of the last 5 minutes is 5 s or more (20 requests minimum)                           | warning                | every minute |
| `sequences`    | An Organization's usable e-NCF ranges of a type have 10% or less left / nothing left             | warning / critical     | every 15 min |
| `certificates` | An active certificate expires within 30 days (critical within 7 days) or has expired             | warning / critical     | every 15 min |
| `webhooks`     | 25% or more of the last 24 hours' ended webhook deliveries failed for good (10 minimum)          | warning                | every 15 min |

`sequences` and `certificates` are customers' own affairs (`isCustomerAlertSource`), checked only for
Organizations in production. Nothing is wrong with BillingSoft, so they are listed on the console for
support and never e-mailed to the operators nor logged as errors. Who is told instead:

| Customer             | e-NCF ranges (`sequences/sequenceNotices.ts`, hourly)                                                | Certificate (`certificates/expiryWarnings.ts`)   |
| -------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| BillingSoft's own    | E-mail: low, used up, 30/14/7/1 days before the last range expires, expired                          | E-mail: 60/30/14/7/1 days before, expired        |
| A partner's customer | Never an e-mail (the partner's service is white-label). Webhook: `sequence.low`, `sequence.expiring` | Never an e-mail. Webhook: `certificate.expiring` |

The webhook is the one registered for that customer. A partner that registered none is not told.

Thresholds are constants at the top of `probes.ts`, `requestMetrics.ts` and `fleetChecks.ts`, each
with its reason. The API latency limit is generous because issuing a document waits for DGII.

## How an operator is told

`alerts.ts` stores every condition (`OperationalAlert`, one per key) and, for the platform's own, e-mails
`OPERATIONS_ALERT_EMAIL` (required in production) when it appears, when it gets worse, every 6 hours
while it persists, and when it clears. The same events are logged (`error` for critical), so Render's
log alerts can be pointed at them too. The admin console's _Monitoreo_ page shows the open and
recently resolved alerts, the customers' own affairs in a section apart, each service's last probe, the month's availability and the API traffic.

Monitoring runs only when `NODE_ENV=production` (a development machine has nothing to alert on).

A check that fails to run (e.g. the database is unreachable mid-check) leaves its alerts as they are:
it never reads as "resolved".

## The availability commitment

DGII requires a committed minimum availability from a PSFE and names no number
(`BILLINGSOFT_ARCHITECTURE.md` §3.8). BillingSoft's own is **99.5% per calendar month (Dominican
time)**: about 3.6 hours of downtime in a 30-day month. It is measured by the `api` probe, which
passes through every layer a customer's browser does. DGII's own outages are not BillingSoft's
downtime and do not count; maintenance that fails the probe does count. The target is
`SLA_TARGET_AVAILABILITY` in `shared/src/monitoring.ts`. It is not published anywhere yet (no public
page may promise a figure before the owner decides to; `COMPLIANCE_CHECKLIST.md` #25).

## What this cannot see

- **The API or MongoDB being down.** The alerts live in MongoDB and are sent by the API process.
  When either is down, nothing here can speak. An external uptime monitor must watch
  `https://api.billingsoft.net/api/health` (and the three hosts) from outside and page the operators
  (`COMPLIANCE_CHECKLIST.md` #25). It is the only thing that covers this case, so it is required
  before L2.
- **The DGII status API** (`statusecf.dgii.gov.do`) is gated by a key DGII has not issued, and its
  response format is undocumented to us. Until then the probe of DGII's authentication service
  stands in: it sees an outage of the service BillingSoft depends on most, not DGII's own account of
  its other services.
- **Frontend errors inside the browser.** Probes see that pages load and how fast, not client-side
  exceptions. Vercel's own analytics and error tracking cover that and are not wired here.
- **Per-instance traffic.** The API's error rate and latency are kept in memory per instance. One
  instance runs today; with several, each judges only its own requests.
- **Alert fatigue controls.** There is no acknowledge or snooze; an Organization that used up a
  range it will never use again stays on the console's customer list until it records a new range or
  is deactivated.
