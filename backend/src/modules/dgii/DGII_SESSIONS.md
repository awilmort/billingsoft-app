# DGII sessions: one token per Organization

Implementation plan 3.1 · Locked-in Decision #4 · BILLINGSOFT_ARCHITECTURE.md §3.4, §5.1.1 ·
2026-10-22

DGII authenticates a **taxpayer**, not a provider: a token is what DGII gives the holder of a
certificate authorized for one RNC, after that certificate signs a semilla. DGII has confirmed its
authentication cannot be proxied across taxpayers. A token used for another Organization's
document would, at best, be refused by DGII and, at worst, act in the wrong taxpayer's name. So
BillingSoft keeps one token per Organization and never lets one cross to another.

## How the code guarantees it

`sessions.ts` is the only holder of DGII tokens, and `dgiiClient.ts` the only code that sends them.

1. **The Organization comes from the tenant context, never from a parameter.** `token()` and
   `invalidate()` take no Organization: they read it from the current tenant context
   (`currentOrganizationId`) and refuse in platform mode or without a context. No caller can ask
   for "the token of Organization X" while acting for Organization Y.
2. **The cache is keyed by that Organization**, and so is the request in flight that concurrent
   callers share. A token is stored under the Organization whose semilla was signed to obtain it.
3. **The semilla is signed by custody for the same Organization.** Custody's `sign()` itself refuses
   an Organization other than the tenant's (certificate custody, plan 2.1). An Organization's
   token can therefore only ever come from its own certificate.
4. **Tokens live in process memory only**: never in the database, the logs or a response. A
   restart costs one semilla exchange per Organization. Each API instance keeps its own tokens,
   which DGII allows.
5. **Background jobs follow the same path.** The polling job enumerates Organizations in platform
   mode, but makes every DGII call inside `runWithTenant(organizationId, …)`, with that
   Organization's session (transmission.service.ts).

## Lifetime

DGII's tokens last one hour. A token is replaced 5 minutes (`REFRESH_MARGIN_MS`) before it
expires, measured from when it was requested using DGII's own `expedido`→`expira` lifetime, so a
clock difference between BillingSoft and DGII cannot make a token look valid when it is not. A token
DGII refuses (401) is dropped, and the call retried once with a new one.

## What proves it

- `sessions.test.ts`: 40 parallel requests alternating between two Organizations each get their
  own Organization's token (a DGII stand-in issues tokens only to the RNC whose certificate signed);
  refusals outside a tenant context; the reuse, refresh and invalidation rules.
- `transmission.test.ts`: the polling job polls two Organizations' submissions, each with its own
  session. The DGII stand-in answers "not found" to a TrackId asked about with another
  taxpayer's token, and refuses a submission whose `RNCEmisor` is not the token's RNC, so any
  leak fails the test.
