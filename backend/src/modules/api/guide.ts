/**
 * The API's guides: what an integrator needs to know that no single operation says. Published in
 * the OpenAPI document (`x-guides`) and on the docs page (`GET /v1/docs`), ahead of the operations.
 */
export interface Guide {
  title: string;
  paragraphs: readonly string[];
}

export const GUIDES: readonly Guide[] = [
  {
    title: 'Integrating a point of sale',
    paragraphs: [
      'For each sale, `POST /invoices` (type `32`, consumer, or `31`, credit-fiscal, when the customer gives an RNC) with two identifiers of your own: `Idempotency-Key`, a value that never changes for that ticket (its UUID), and `externalRef`, the ticket number the cashier sees. The document is issued and signed at once, so the register does not wait for DGII.',
      'Print from the answer: `encf`, `total`, `securityCode` and `qrUrl` are what a receipt carries. For the rest of what DGII asks a print to show (issuer, lines, ITBIS, dates, the legend of a document issued in contingency), `GET /documents/{id}/print` returns it as data, so a thermal printer can draw its own receipt; `GET /documents/{id}/pdf` is the same as a PDF.',
      'Follow the verdict without polling: register a webhook and listen for `document.accepted`, `document.rejected` and `document.conditionally_accepted`, or read `GET /documents/{id}` when you need to. A rejected document cannot be used again: issue a new one for the sale.',
    ],
  },
  {
    title: 'When the connection fails',
    paragraphs: [
      'Send the same `POST` again with the same `Idempotency-Key`: if the first one reached BillingSoft you get the original answer, flagged with an `Idempotent-Replayed: true` header, and nothing is issued twice. If your system lost the key (a crash, a restart), look the ticket up before issuing again: `GET /documents?externalRef=<ticket number>`.',
      'Keep a queue of the tickets you could not send and replay it in order when the link returns. Each is a normal request; there is no separate offline endpoint.',
    ],
  },
  {
    title: 'When DGII is down',
    paragraphs: [
      'BillingSoft still issues and signs the document. Its `status` stays `signed`, `dgiiError` says why, and BillingSoft sends it to DGII by itself when DGII is back; you do not retry. Print as usual, and print the `contingencyLegend` of `GET /documents/{id}/print` when it has one. Your webhook hears `contingency.entered` and `contingency.regularized`.',
    ],
  },
  {
    title: 'Limits, quota and numbering',
    paragraphs: [
      'Requests are limited to 300 a minute for each API key and each Organization it acts for; beyond that the answer is 429 `RATE_LIMITED`, with the standard `RateLimit` headers saying when to try again. A partner’s customers each have their own allowance.',
      'The plan’s transactions are counted by calendar month (Dominican time): they start again on the 1st of every month, whichever day the plan is charged, and the month a plan starts in it has all of them, however few days are left. A plan that is changed starts that day with all of the new plan’s. `GET /subscription` says how many are included and used (`period` is the month), the day the plan is charged next (`nextChargeOn`), what an extra one costs, and recommends a larger plan when the month has cost more than one would have. The e-CF issued to production on the free trial are marked and counted apart: they are never taken from the plan. A plan paid by card that has used everything it includes and bought answers 402 `QUOTA_EXCEEDED` (or `PAYMENT_REQUIRED` if it is not paid); a custom contract, a partner and its customers are never blocked, and their extras are charged in the first charge after the month is over, and in a charge of their own when a plan ends or is replaced.',
      'Each e-NCF comes from a range DGII authorized (`POST /sequences`). Your webhook hears `sequence.low` before one runs out: ask DGII for the next range in time, since a type with no range left cannot be issued.',
    ],
  },
  {
    title: 'Software that serves many businesses (partners)',
    paragraphs: [
      'A POS or ERP vendor is a partner: an operator assigns it the Partner plan, and it provisions each business with `POST /partner/organizations`, then acts for it with the same key, naming it in the `BillingSoft-Organization` header. A business has no users and never visits BillingSoft: you show it the certificate upload and the DGII certification inside your own app (see “Certifying your customers inside your app”) and follow it with `GET /certification`, the `process` of `GET /partner/organizations`, and the webhook events.',
      'Choose each customer’s plan from `GET /plans` (`plan: custom` with `customTransactions` for a volume the largest plan does not cover: from 30,000 transactions a month, in steps of 5,000). The partner is charged once a month for everything (a partner always pays monthly, and so do its customers): one charge on the day its own plan started and every month after, with its platform fee, one line for each plan its customers use (the plan, its price and how many customers are on it) and one for the extra transactions of the last calendar month that is over at each price. A customer you add part-way through your cycle is charged for the days left, prorated: at once, in a charge of its own, when 15 or more days are left, and in your next monthly charge when fewer are (that charge also has the customer’s full plan). Either way you are emailed when a customer is added, with the amount. The customer has all the transactions of its plan from the day it is added, and they start again on the 1st of every month, like everyone’s: they are counted by calendar month, not in your cycle. If a customer’s plan changes or it is deactivated, what it issued beyond its plan and no charge has carried yet is charged to you in a charge of its own. `GET /partner/statement` shows what each customer costs, the prorated amounts waiting for your next charge, the day you are charged next (`nextChargeOn`), and how many transactions the current month has used. Read one customer’s usage with `GET /subscription` and its header.',
    ],
  },
  {
    title: 'Certifying your customers inside your app',
    paragraphs: [
      'Before an Organization can issue e-CF in production it needs a digital certificate (a .p12 or .pfx file, issued to the person who represents the taxpayer) and DGII’s approval as an electronic issuer. The process is long: the person asks DGII for the authorization in DGII’s Oficina Virtual (only they can), DGII answers in that mailbox, and BillingSoft then does the rest in DGII’s certification portal — signing, sending DGII’s tests and answering its calls — which takes from hours to days, depending on DGII. BillingSoft owns that process: when DGII changes something, BillingSoft changes with it, and you change nothing.',
      'The simplest way is the embeddable component. Your server calls `POST /certification/sessions` (your key, with `BillingSoft-Organization` for a customer) and gives the `url` to your page, which shows it with `<script src="https://app.billingsoft.net/embed/v1.js"></script>` and `BillingSoft.mount(element, { getSession: () => fetch(\'/your-endpoint\').then((r) => r.json()) })`. It asks for the digital certificate, explains the Oficina Virtual step, takes the DGII portal password, runs the certification and shows where it stands. The file and the passwords go from the person’s browser to BillingSoft: they never pass through your servers. It lasts while it is in use and asks you for a new session when one ends, so it can stay open for the days the process takes. Pass `user` to say who is using it: the same component serves your customer’s own screen and the page of your admin console where your staff help a customer, and the Organization’s audit trail tells them apart.',
      'To build the screens yourself, use the API: `POST /certificate` uploads the digital certificate, `PUT /certification/portal-password` gives BillingSoft the DGII portal password (it also begins the certification), `POST /certification/start` and `POST /certification/pause` run it, and `GET /certification` says where it stands. Prefer the component for anything your customers type themselves: these two requests carry the file and a password, so keep them out of your logs, error reports and proxies.',
      'Follow it without polling. `GET /certification` gives `status` (`not_started`, `in_progress`, `needs_action`, `complete`, `certified`) and `stage`; the `process` and `certificate` of every customer in `GET /partner/organizations` let a console show who is waiting for what. Register a webhook for each customer: `certification.progressed` says it reached another stage, `certification.needs_action` that a person must act (with DGII’s own words and a `hint` of what to do), `certificate.uploaded` and `certificate.expiring` follow the certificate (BillingSoft sends your customers no email: you tell them), and `organization.certified` that it can issue for real.',
    ],
  },
];
