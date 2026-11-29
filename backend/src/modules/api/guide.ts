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
      'A POS or ERP vendor is a partner: an operator assigns it the Partner plan, and it provisions each business with `POST /partner/organizations`, then acts for it with the same key, naming it in the `BillingSoft-Organization` header. Each business completes DGII’s certification and manages its digital certificate in the BillingSoft dashboard; follow it with `GET /onboarding` and the `organization.certified` event.',
      'Choose each customer’s plan from `GET /plans` (`plan: custom` with `customTransactions` for a volume the largest plan does not cover: from 30,000 transactions a month, in steps of 5,000). The partner is charged once a month for everything (a partner always pays monthly, and so do its customers): one charge on the day its own plan started and every month after, with its platform fee, one line for each plan its customers use (the plan, its price and how many customers are on it) and one for the extra transactions of the last calendar month that is over at each price. A customer you add part-way through your cycle is charged for the days left, prorated: at once, in a charge of its own, when 15 or more days are left, and in your next monthly charge when fewer are (that charge also has the customer’s full plan). Either way you are emailed when a customer is added, with the amount. The customer has all the transactions of its plan from the day it is added, and they start again on the 1st of every month, like everyone’s: they are counted by calendar month, not in your cycle. If a customer’s plan changes or it is deactivated, what it issued beyond its plan and no charge has carried yet is charged to you in a charge of its own. `GET /partner/statement` shows what each customer costs, the prorated amounts waiting for your next charge, the day you are charged next (`nextChargeOn`), and how many transactions the current month has used. Read one customer’s usage with `GET /subscription` and its header.',
    ],
  },
];
