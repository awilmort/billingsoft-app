import {
  annulSequencesRequestSchema,
  annulSequencesResponseSchema,
  apiConfigTestResponseSchema,
  apiDirectoryResponseSchema,
  apiDocumentDetailResponseSchema,
  apiDocumentPreviewRequestSchema,
  apiDocumentRequestSchema,
  apiDocumentResponseSchema,
  activeCertificateResponseSchema,
  apiCertificationResponseSchema,
  apiOnboardingResponseSchema,
  certificateResponseSchema,
  createEmbedSessionRequestSchema,
  createPartnerOrganizationRequestSchema,
  decideRequestSchema,
  documentListResponseSchema,
  documentPreviewResponseSchema,
  embedSessionResponseSchema,
  incomePaymentListResponseSchema,
  createLinkRequestSchema,
  linkRequestResponseSchema,
  partnerOrganizationListResponseSchema,
  plansResponseSchema,
  portalPasswordRequestSchema,
  printedDocumentResponseSchema,
  partnerOrganizationResponseSchema,
  partnerStatementResponseSchema,
  receivedDocumentListResponseSchema,
  receivedDocumentResponseSchema,
  recordSequenceRequestSchema,
  sequenceListResponseSchema,
  sequenceResponseSchema,
  setWebhookRequestSchema,
  subscriptionResponseSchema,
  updatePartnerOrganizationRequestSchema,
  uploadCertificateRequestSchema,
  webhookResponseSchema,
  webhookSecretResponseSchema,
  type DocumentRoute,
} from '@billingsoft/shared';
import type { z } from 'zod';

/**
 * The public API's operations (implementation plan 11; BILLINGSOFT_ARCHITECTURE.md §6.1) — one
 * table, from which the OpenAPI document is generated, so every route is documented with the very
 * schemas that validate it (a test fails when a route is not in this table, or the reverse).
 */
export interface Operation {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** OpenAPI path syntax: `/documents/{id}`. */
  path: string;
  tag: 'Documents' | 'Sequences' | 'Received' | 'Webhook' | 'Account' | 'Certification' | 'Partner';
  summary: string;
  description?: string;
  /** The JSON body. */
  body?: z.ZodType;
  /** Query parameters. */
  query?: readonly { name: string; description: string; required: boolean }[];
  /**
   * A partner's own route: it acts for the partner, so the `BillingSoft-Organization` header that
   * makes every other route act for a customer is not accepted.
   */
  partnerOnly?: boolean;
  /** For the company behind BillingSoft alone: left out of the published documentation. */
  internal?: boolean;
  /** Sends and requires an `Idempotency-Key`. */
  idempotent?: boolean;
  /** The success status and the JSON body answered (absent for a file, or for a 204). */
  success: { status: number; schema?: z.ZodType; contentType?: string; description: string };
  /** A realistic request body, validated against `body` by the tests. */
  example?: unknown;
}

const LINE = {
  name: 'Suscripción mensual BillingSoft',
  kind: 'service',
  quantity: '1',
  unitPrice: '2500.00',
  tax: 'itbis18',
};

export const EXAMPLES = {
  invoices: {
    type: '31',
    buyer: { name: 'Hotel Ejemplo, S.A.', rnc: '101000002', email: 'cuentas@hotel.example' },
    incomeType: '01',
    payment: { type: 'credit', dueOn: '2026-11-30' },
    lines: [LINE],
  },
  'credit-notes': {
    buyer: { name: 'Hotel Ejemplo, S.A.', rnc: '101000002' },
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ ...LINE, unitPrice: '1000.00' }],
    reference: {
      ncf: 'E310000000001',
      issuedOn: '2026-10-22',
      modification: 'correctsAmounts',
      reason: 'Descuento acordado',
    },
  },
  'debit-notes': {
    buyer: { name: 'Hotel Ejemplo, S.A.', rnc: '101000002' },
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ ...LINE, name: 'Intereses por mora', tax: 'exempt', unitPrice: '150.00' }],
    reference: { ncf: 'E310000000001', issuedOn: '2026-10-22', modification: 'correctsAmounts' },
  },
  // A restaurant table: prices as the menu shows them (ITBIS included), the 10% legal tip (dine-in
  // only), and a courtesy discount on what is taxed at 18%.
  restaurant: {
    type: '32',
    incomeType: '01',
    payment: { type: 'cash' },
    // What the register charged: BillingSoft answers 409 if it would invoice another total.
    expectedTotal: '2050.16',
    pricesIncludeTax: true,
    legalTip: true,
    lines: [
      {
        name: 'Parrillada para dos',
        kind: 'good',
        quantity: '1',
        unitPrice: '1500.00',
        tax: 'itbis18',
      },
      { name: 'Cerveza', kind: 'good', quantity: '4', unitPrice: '150.00', tax: 'itbis18' },
    ],
    adjustments: [
      {
        kind: 'discount',
        description: 'Cortesía de la casa',
        tax: 'itbis18',
        mode: 'percent',
        value: '10',
      },
    ],
  },
  other: {
    type: '43',
    payment: { type: 'cash' },
    lines: [{ name: 'Peaje', kind: 'service', quantity: '2', unitPrice: '100.00', tax: 'exempt' }],
  },
  annul: { ranges: [{ documentType: '31', from: 90, to: 100 }] },
  sequence: { documentType: '31', rangeStart: 1, rangeEnd: 1000, expiresOn: '2027-12-31' },
  decision: { decision: 'rejected', reason: 'Mercancía no recibida' },
  webhook: { url: 'https://pilloto.example/webhooks/billingsoft' },
  customer: {
    externalRef: 'tenant_8f2c1a',
    rnc: '131000001',
    razonSocial: 'Hotel Ejemplo, S.R.L.',
    address: 'Av. Winston Churchill 100, Santo Domingo',
    plan: 'essential',
  },
  // Not a real certificate: the file's bytes as base64.
  certificate: { p12: 'QmFzZTY0IGRlbCBhcmNoaXZvIC5wMTI=', password: 'la contraseña del archivo' },
  portalPassword: { password: 'la contraseña que creó en el portal de la DGII' },
  embedSession: {
    origin: 'https://app.pilloto.example',
    components: ['certificate', 'certification'],
    locale: 'es',
    accentColor: '#0b6e4f',
    user: { name: 'María Pérez', email: 'maria@pilloto.example', role: 'partner_staff' },
  },
  linkRequest: { rnc: '101000001', externalRef: '665f1c2ab7e4d2a9c0d1e2f3' },
  customerUpdate: { plan: 'pro', address: 'Av. Abraham Lincoln 50, Santo Domingo' },
} as const satisfies Record<string, unknown>;

const documentOperation = (
  route: DocumentRoute,
  summary: string,
  description: string,
): Operation => ({
  method: 'post',
  path: `/${route}`,
  tag: 'Documents',
  summary,
  description,
  body: apiDocumentRequestSchema(route),
  idempotent: true,
  success: {
    status: 201,
    schema: apiDocumentResponseSchema,
    description:
      "The document is issued, signed and sent to DGII. `status` follows DGII (`in_process`, then a verdict); if DGII could not be reached it stays `signed`, `dgiiError` says why, and BillingSoft sends it again. `externalRef` (your own identifier, such as a POS ticket number) comes back with it, and `total`, `securityCode` and `qrUrl` are what a receipt prints. `lines` (each line's `amount`, with its `discount` and `surcharge`), `adjustments` and `totals` are the same as the preview of this body answers. With `expectedTotal`, nothing is issued if BillingSoft's total is another (409 `TOTAL_MISMATCH`). A repeated Idempotency-Key answers the original status and body, with an `Idempotent-Replayed: true` header.",
  },
  example: EXAMPLES[route],
});

export const OPERATIONS: readonly Operation[] = [
  documentOperation(
    'invoices',
    'Issue an invoice',
    'A credit-fiscal invoice (31) or a consumer invoice (32). A consumer invoice under DOP 250,000 reaches DGII as its summary (RFCE). A point of sale sends its ticket number as `externalRef` and a stable `Idempotency-Key` for the ticket (see the guides).',
  ),
  documentOperation(
    'credit-notes',
    'Issue a credit note',
    'Type 34. `reference` names the document it modifies; a credit note cannot credit more than that document, when it is one issued through BillingSoft.',
  ),
  documentOperation(
    'debit-notes',
    'Issue a debit note',
    'Type 33, with `reference` as a credit note.',
  ),
  documentOperation(
    'other',
    'Issue a purchase, minor-expense, special-regime, government, export or payment-abroad document',
    'Types 41, 43, 44, 45, 46 and 47: `type` is required, and each admits the fields its rules say (buyer, withholding, taxes, income type).',
  ),
  {
    method: 'post',
    path: '/documents/preview',
    tag: 'Documents',
    summary: 'Preview a document before issuing it',
    description:
      "Takes the body of any issue request (`type` required) and answers what issuing it would state, without issuing it: the amount of each line (with the discount and surcharge it carries), of each global discount and surcharge, and the totals with the legal tip apart. It applies the same rules as issuing, so a point of sale can show its customer the bill and charge `totals.total`; for a note, that includes the limit on what it may credit. With `expectedTotal` it answers 409 `TOTAL_MISMATCH` when BillingSoft's total is another. With prices that include ITBIS (`pricesIncludeTax`) the total can differ by a centavo from the sum of the prices, because DGII computes the base and the ITBIS with its own rounding. `legalTip` (10%, only for what is consumed at the establishment, never takeout or delivery) and `adjustments` (global discounts and surcharges by tax category) are off unless you send them. Nothing is consumed: no e-NCF, no transaction.",
    body: apiDocumentPreviewRequestSchema,
    success: {
      status: 200,
      schema: documentPreviewResponseSchema,
      description: 'What the document would state.',
    },
    example: EXAMPLES.restaurant,
  },
  {
    method: 'get',
    path: '/documents/{id}',
    tag: 'Documents',
    summary: 'Get a document',
    description:
      'Its status, e-NCF, security code, lines, DGII submissions and answers, and the notes issued on it.',
    success: {
      status: 200,
      schema: apiDocumentDetailResponseSchema,
      description: 'The document.',
    },
  },
  {
    method: 'get',
    path: '/documents/{id}/xml',
    tag: 'Documents',
    summary: 'Download the signed XML',
    success: { status: 200, contentType: 'application/xml', description: 'The e-CF as issued.' },
  },
  {
    method: 'get',
    path: '/documents/{id}/print',
    tag: 'Documents',
    summary: 'Get what a printed receipt shows',
    description:
      'The printed representation as data, read from the signed XML: the issuer, buyer, lines with their ITBIS, totals, the dates as DGII prints them (`dd-MM-yyyy`), the security code, and `timbreUrl`, what the QR code holds. A point of sale draws its own receipt from it (a thermal printer, say). A document issued in contingency carries a `contingencyLegend` that the print must show.',
    success: {
      status: 200,
      schema: printedDocumentResponseSchema,
      description: 'What the print shows.',
    },
  },
  {
    method: 'get',
    path: '/documents/{id}/pdf',
    tag: 'Documents',
    summary: 'Download the printed representation',
    success: { status: 200, contentType: 'application/pdf', description: 'The PDF with its QR.' },
  },
  {
    method: 'post',
    path: '/documents/{id}/refresh-status',
    tag: 'Documents',
    summary: 'Ask DGII for the verdict now',
    description:
      'BillingSoft polls DGII itself and tells your webhook; use this to look sooner. 502 `DGII_ERROR` if DGII could not be asked.',
    success: { status: 200, schema: apiDocumentDetailResponseSchema, description: 'The document.' },
  },
  {
    method: 'post',
    path: '/sequences/annul',
    tag: 'Sequences',
    summary: 'Cancel unused e-NCFs',
    description:
      'Cancels numbers never used, and documents signed but never sent. A document that was sent is voided with a credit note instead.',
    body: annulSequencesRequestSchema,
    success: {
      status: 200,
      schema: annulSequencesResponseSchema,
      description: 'DGII received it.',
    },
    example: EXAMPLES.annul,
  },
  {
    method: 'get',
    path: '/documents',
    tag: 'Documents',
    summary: 'List documents',
    description:
      'The Organization’s issued documents, newest first, 25 to a page. Filters combine; `from` and `to` are issue dates (`YYYY-MM-DD`), `q` matches part of an e-NCF and `externalRef` is your own identifier.',
    query: [
      { name: 'page', description: 'From 1.', required: false },
      { name: 'type', description: 'A document type: 31, 32, 33, 34, 41, 43…47.', required: false },
      {
        name: 'status',
        description:
          'signed, in_process, accepted, conditionally_accepted, rejected, unresolved or annulled.',
        required: false,
      },
      { name: 'customerId', description: 'Documents issued to this customer.', required: false },
      { name: 'from', description: 'Issued on or after this day.', required: false },
      { name: 'to', description: 'Issued on or before this day.', required: false },
      { name: 'q', description: 'Part of an e-NCF.', required: false },
      {
        name: 'externalRef',
        description:
          'The identifier you sent as `externalRef`, exactly: find a ticket whose answer was lost, before issuing it again.',
        required: false,
      },
    ],
    success: { status: 200, schema: documentListResponseSchema, description: 'One page.' },
  },
  {
    method: 'get',
    path: '/onboarding',
    tag: 'Account',
    summary: 'Check whether the Organization can issue in production',
    description:
      'The onboarding checklist and where DGII’s certification stands: `not_started` and `in_progress` Organizations work in DGII’s test environments, whose documents have no fiscal value; only `certified` (environment `ecf`) issues fiscally valid documents. Upload the digital certificate and complete the certification through this API or the embeddable component (see `/certificate` and `/certification`); the `organization.certified` webhook event tells you when it is done.',
    success: { status: 200, schema: apiOnboardingResponseSchema, description: 'The checklist.' },
  },
  {
    method: 'get',
    path: '/certificate',
    tag: 'Certification',
    summary: 'Get the digital certificate in use',
    description:
      'The Organization’s active signing certificate — its holder, issuer, validity and `state` (`valid`, `expiring` in 30 days or less, `expired`, `not_yet_valid`) — or `null` when none was uploaded. Only a `valid` or `expiring` certificate can sign. The private key is never returned, by this or any other route.',
    success: {
      status: 200,
      schema: activeCertificateResponseSchema,
      description: 'The certificate, or `null`.',
    },
  },
  {
    method: 'post',
    path: '/certificate',
    tag: 'Certification',
    summary: 'Upload the digital certificate',
    description:
      'The Organization’s certificate as a PKCS#12 file (.p12/.pfx) in base64, with its password. It becomes the active certificate and replaces the previous one, whose private key is deleted. The file and the password are never stored: BillingSoft keeps the key only under envelope encryption. 400 names what is wrong with the file (`fields.p12`) or the password (`fields.password`). Do not log this request’s body. If your customers type the file and password themselves, prefer the embeddable component (`POST /certification/sessions`): the file then goes from their browser to BillingSoft and never through your servers.',
    body: uploadCertificateRequestSchema,
    success: {
      status: 201,
      schema: certificateResponseSchema,
      description: 'The new certificate.',
    },
    example: EXAMPLES.certificate,
  },
  {
    method: 'get',
    path: '/certification',
    tag: 'Certification',
    summary: 'Check where DGII’s certification stands',
    description:
      'The certification process in terms that do not change when DGII changes its portal. `status`: `not_started`; `in_progress` (BillingSoft is working on it, or DGII is reviewing what it sent: it checks again by itself, for hours or days); `needs_action` (a person has to do something: `phase` says what — `needs_password` for the DGII portal password, `blocked` for something DGII refused, with its own words in `message` and `hint` for what to do, `idle` when it was paused); `complete` (DGII finished, and the Organization is not in production yet: BillingSoft moves it by itself the moment it sees the automated process finished, so you will rarely see this); `certified` (in production). `stage` is where it is: `requirements`, `application`, `data_tests`, `approval_tests`, `simulation`, `printed`, `communication` or `production`. You need not poll: the `certification.progressed` and `certification.needs_action` webhook events say when it changes, and `organization.certified` when it is done.',
    success: { status: 200, schema: apiCertificationResponseSchema, description: 'The process.' },
  },
  {
    method: 'put',
    path: '/certification/portal-password',
    tag: 'Certification',
    summary: 'Give BillingSoft the DGII portal password',
    description:
      'Once DGII approves the Organization’s request to become an electronic issuer, it sends the Organization (in its Oficina Virtual mailbox) the access to its certification portal, where the Organization creates a password. BillingSoft keeps it sealed, uses it only to sign in to that portal for the Organization, and deletes it when the certification ends. This also begins the certification, if it had not begun. Do not log this request’s body. Then `POST /certification/start`.',
    body: portalPasswordRequestSchema,
    success: { status: 200, schema: apiCertificationResponseSchema, description: 'The process.' },
    example: EXAMPLES.portalPassword,
  },
  {
    method: 'post',
    path: '/certification/start',
    tag: 'Certification',
    summary: 'Start the certification, or continue it',
    description:
      'BillingSoft signs in to DGII’s certification portal as the Organization and does the whole process in the background: it signs DGII’s files with the Organization’s certificate, generates and sends the test documents and answers DGII’s tests. It continues after a pause, and after it stopped on something DGII refused once that is fixed (`needs_action`). 409 when the portal password or a valid certificate is missing, with what is missing.',
    success: { status: 200, schema: apiCertificationResponseSchema, description: 'The process.' },
  },
  {
    method: 'post',
    path: '/certification/pause',
    tag: 'Certification',
    summary: 'Pause the certification',
    description: 'A step in progress finishes; nothing more is done until `start`.',
    success: { status: 200, schema: apiCertificationResponseSchema, description: 'The process.' },
  },
  {
    method: 'post',
    path: '/certification/sessions',
    tag: 'Certification',
    summary: 'Open the embeddable certification component',
    description:
      'Lets your customer upload its digital certificate and follow its DGII certification inside your own pages, without visiting BillingSoft. Your server asks for a session (with your key and the `BillingSoft-Organization` header, or without it for your own Organization); you answer your page with the `url`, and the page shows it in an iframe — `<script src="https://app.billingsoft.net/embed/v1.js">` then `BillingSoft.mount(element, { getSession })` does it, and asks you for a new session when one ends. Or open the `url` as a page of its own and send the person back to `returnUrl`. The `url` works once and for 10 minutes: do not log or store it. The page trades it for a token that lasts while it is used (up to 8 hours), and talks to BillingSoft directly: the file and the passwords never go through your servers. `origin` is the page that frames the component (it alone may); `components` limits what the session can do; `accentColor` styles it (the page never names BillingSoft or any product); `user` (who is using it: the customer, or your staff acting for it) is recorded in the Organization’s audit trail. The same component serves your customer’s own screen and your admin console.',
    body: createEmbedSessionRequestSchema,
    success: {
      status: 201,
      schema: embedSessionResponseSchema,
      description: 'The `url` to show, and when it stops working if nobody opens it.',
    },
    example: EXAMPLES.embedSession,
  },
  {
    method: 'get',
    path: '/sequences',
    tag: 'Sequences',
    summary: 'List the e-NCF ranges',
    description:
      'The ranges DGII authorized the Organization, by type, with what each has left and whether it can number documents now.',
    success: { status: 200, schema: sequenceListResponseSchema, description: 'The ranges.' },
  },
  {
    method: 'post',
    path: '/sequences',
    tag: 'Sequences',
    summary: 'Record an authorized e-NCF range',
    description:
      'Types 31, 33, 41, 43–47 ranges expire and need `expiresOn`; 32 and 34 do not and refuse it. 409 if the range overlaps one already recorded for the type.',
    body: recordSequenceRequestSchema,
    success: { status: 201, schema: sequenceResponseSchema, description: 'The recorded range.' },
    example: EXAMPLES.sequence,
  },
  {
    method: 'get',
    path: '/received',
    tag: 'Received',
    summary: 'List the documents other issuers sent',
    description:
      'The Organization’s inbox, newest first, 25 to a page. `filter`: `undecided`, `approved` or `rejected`; `q` matches the issuer’s name or RNC, or the e-NCF. The `document.received` webhook event announces each arrival.',
    query: [
      { name: 'page', description: 'From 1.', required: false },
      { name: 'filter', description: 'undecided, approved or rejected.', required: false },
      { name: 'q', description: 'Issuer name, RNC or e-NCF.', required: false },
    ],
    success: { status: 200, schema: receivedDocumentListResponseSchema, description: 'One page.' },
  },
  {
    method: 'get',
    path: '/received/{id}',
    tag: 'Received',
    summary: 'Get a received document',
    description: 'Its data, the commercial approval decided on it and where each delivery stands.',
    success: {
      status: 200,
      schema: receivedDocumentResponseSchema,
      description: 'The received document.',
    },
  },
  {
    method: 'get',
    path: '/received/{id}/xml',
    tag: 'Received',
    summary: 'Download a received document’s XML',
    success: { status: 200, contentType: 'application/xml', description: 'The e-CF as received.' },
  },
  {
    method: 'get',
    path: '/received/{id}/acknowledgment',
    tag: 'Received',
    summary: 'Download the acknowledgment answered for it',
    success: { status: 200, contentType: 'application/xml', description: 'The signed ARECF.' },
  },
  {
    method: 'get',
    path: '/received/{id}/pdf',
    tag: 'Received',
    summary: 'Download a received document’s printed representation',
    success: { status: 200, contentType: 'application/pdf', description: 'The PDF.' },
  },
  {
    method: 'post',
    path: '/received/{id}/decision',
    tag: 'Received',
    summary: 'Approve or reject a received document (commercial approval)',
    description:
      'Signs the approval with the Organization’s certificate and sends it to DGII and to the issuer, once: 409 if already decided. A rejection needs its `reason`.',
    body: decideRequestSchema,
    success: {
      status: 201,
      schema: receivedDocumentResponseSchema,
      description: 'The document, with the decision and its deliveries.',
    },
    example: EXAMPLES.decision,
  },
  {
    method: 'post',
    path: '/received/{id}/deliveries/{target}/retry',
    tag: 'Received',
    summary: 'Send a failed approval delivery again',
    description:
      'BillingSoft retries deliveries itself for 72 hours; one that then shows `failed` is sent again here. `target` is `dgii` or `issuer`. 409 for a delivery that has not failed.',
    success: {
      status: 200,
      schema: receivedDocumentResponseSchema,
      description: 'The document.',
    },
  },
  {
    method: 'get',
    path: '/webhook',
    tag: 'Webhook',
    summary: 'Get the webhook and its latest deliveries',
    success: { status: 200, schema: webhookResponseSchema, description: 'The webhook.' },
  },
  {
    method: 'put',
    path: '/webhook',
    tag: 'Webhook',
    summary: 'Register the webhook URL',
    description:
      'An https URL that resolves to a public address. The first registration creates the signing secret and returns it this once; registering again only changes the URL. A partner registers one for each customer it acts for.',
    body: setWebhookRequestSchema,
    success: {
      status: 200,
      schema: webhookSecretResponseSchema,
      description: 'The webhook, and its `secret` when it was just created.',
    },
    example: EXAMPLES.webhook,
  },
  {
    method: 'post',
    path: '/webhook/rotate-secret',
    tag: 'Webhook',
    summary: 'Replace the webhook’s signing secret',
    success: {
      status: 200,
      schema: webhookSecretResponseSchema,
      description: 'The webhook and its new `secret`, shown this once.',
    },
  },
  {
    method: 'delete',
    path: '/webhook',
    tag: 'Webhook',
    summary: 'Remove the webhook',
    success: { status: 204, description: 'Removed; queued events are not sent.' },
  },
  {
    method: 'get',
    path: '/plans',
    tag: 'Account',
    summary: 'List the plans and their current prices',
    description:
      'Esencial, Pro, Max, Business and Scale: users and monthly transactions included, the retail price per month or for a year paid up front (10% off), what each transaction beyond those included costs, and — as `partnerPrice` — what a customer on the plan costs a partner (`partnerDiscountPercent` below retail; the plan’s price only, not the extra transactions); and, as `partnerPlan`, the platform fee of the Partner plan itself. `customPlan` says how a custom plan is sized and priced, for a volume the largest plan does not cover: `transactions` a month, from `minTransactions` in steps of `stepTransactions`, at `stepPrice` per step (a partner pays that less `partnerDiscountPercent`), with extra transactions at `overageUnitPrice`. These are the price list’s prices today: an operator can change them. All in Dominican pesos. Use `id` as the `plan` of a customer you provision; for a custom plan send `plan: custom` and `customTransactions`.',
    success: { status: 200, schema: plansResponseSchema, description: 'The plans.' },
  },
  {
    method: 'get',
    path: '/subscription',
    tag: 'Account',
    summary: 'Get the Organization’s plan and this month’s usage',
    description:
      'Its plan, the users it has of those the plan includes, and the e-CF issued this calendar month (Dominican time) against those included: `period` is that month, or starts on the day its plan did when that was this month, and every plan’s transactions start again on the 1st, whichever day the plan is charged. `nextChargeOn` is the day BillingSoft charges the plan next (`null` when nothing will be: a trial, a customer a partner pays for, a cancelled renewal). Documents issued on the free trial are counted apart: they are never taken from the plan. Issuing is never blocked by usage on a plan paid by transfer; transactions beyond the plan’s are reported as `extra`, with what they cost at `overageUnitPrice` and `overageAmount`, and charged in the first charge after the month is over. When the month has cost more than a larger plan would have, `recommendation` names that plan and what it would have cost (`null` otherwise): show it to the customer. A custom plan is agreed for the `transactions.included` of its contract, charged in advance for the month, with the extras of the last month that is over; `customPlanRequest` is the custom plan the Organization asked for, until an operator answers. Documents issued to DGII’s certification environment (`certecf`) are not transactions. A partner sends `BillingSoft-Organization` to read a customer’s: its `charge` is then what BillingSoft charges the partner for that customer, and its `recommendation` is compared at that price.',
    success: {
      status: 200,
      schema: subscriptionResponseSchema,
      description: 'The subscription and its usage.',
    },
  },
  {
    method: 'get',
    path: '/partner/organizations',
    tag: 'Partner',
    summary: 'List the partner’s customers',
    description:
      'For partners. The Organizations this partner provisioned, newest first, 25 to a page; `externalRef` finds the one with your own identifier. Each carries where its digital certificate (`certificate`) and its DGII certification (`process`) stand, so a console can list who is waiting for what — a customer with `process.status: needs_action` is waiting for a person.',
    partnerOnly: true,
    query: [
      { name: 'page', description: 'From 1.', required: false },
      { name: 'externalRef', description: 'Your identifier for the customer.', required: false },
    ],
    success: {
      status: 200,
      schema: partnerOrganizationListResponseSchema,
      description: 'One page.',
    },
  },
  {
    method: 'get',
    path: '/partner/statement',
    tag: 'Partner',
    summary: 'What the partner owes BillingSoft this month',
    description:
      'For partners. Its own plan’s platform fee and each active customer’s plan at your price, with the extra transactions of the current calendar month (`period`) so far, which go on the first charge after the month is over, `nextChargeOn` (the day you are charged next), and, on the line of a customer added part-way through the previous cycle, what it owes for those days (`prorated`), which goes on your next charge. `totals.monthly` adds it all up. It is the figure you are billed: your charge on the day your next cycle starts shows the plans grouped, one line for each, not one per customer.',
    partnerOnly: true,
    success: {
      status: 200,
      schema: partnerStatementResponseSchema,
      description: 'The statement.',
    },
  },
  {
    method: 'get',
    path: '/own/payments',
    tag: 'Account',
    summary: 'What BillingSoft’s customers paid it',
    internal: true,
    query: [{ name: 'since', description: 'Changed at or after this moment.', required: false }],
    success: { status: 200, schema: incomePaymentListResponseSchema, description: 'One page.' },
  },
  {
    method: 'post',
    path: '/partner/organizations',
    tag: 'Partner',
    summary: 'Provision a customer’s Organization',
    description:
      'For partners. Creates the Organization (in DGII’s test environment, on the `plan` you send — see `GET /plans`; for `plan: custom` also send `customTransactions`, from 30,000 in steps of 5,000, and BillingSoft prices it by its size). It has no users: your customer never signs in to BillingSoft, so BillingSoft sends it no email either — you act for it with the `BillingSoft-Organization` header and show it the certificate upload and the certification (`POST /certification/sessions`, or `/certificate` and `/certification`). Follow the progress with `GET /certification`, `certificate` and `process` here, and the webhook events. 409 if the RNC or `externalRef` already exists. To test your integration, send `sandbox: true` instead of an `rnc`: a customer for testing costs nothing, works only in DGII’s test environment, gets an RNC of BillingSoft’s choosing and counts toward a limit of 5 (409 beyond it); `DELETE` removes it for good.',
    partnerOnly: true,
    body: createPartnerOrganizationRequestSchema,
    success: {
      status: 201,
      schema: partnerOrganizationResponseSchema,
      description: 'The Organization; its `id` goes in the `BillingSoft-Organization` header.',
    },
    example: EXAMPLES.customer,
  },
  {
    method: 'get',
    path: '/partner/organizations/{id}',
    tag: 'Partner',
    summary: 'Get a customer’s Organization',
    description: 'For partners.',
    partnerOnly: true,
    success: {
      status: 200,
      schema: partnerOrganizationResponseSchema,
      description: 'The Organization, its certificate and where its certification stands.',
    },
  },
  {
    method: 'patch',
    path: '/partner/organizations/{id}',
    tag: 'Partner',
    summary: 'Update a customer’s Organization',
    description:
      'For partners. Its business name, address or `plan`, or `isActive: false` to deactivate it (a real customer is never deleted: its fiscal records are kept). To put it on a custom plan, or to resize the one it has, send `plan: custom` with `customTransactions`: the new size is charged from now, and the one it replaces is kept for the month it changes in. The RNC and the DGII environment do not change here, except for a customer for testing: `sandbox: false` with the company’s `rnc` makes it a real customer (it starts in the test environment, without the certificate or certification it had, and is billed from now: its days on your next charge, then in full).',
    partnerOnly: true,
    body: updatePartnerOrganizationRequestSchema,
    success: {
      status: 200,
      schema: partnerOrganizationResponseSchema,
      description: 'The Organization.',
    },
    example: EXAMPLES.customerUpdate,
  },
  {
    method: 'delete',
    path: '/partner/organizations/{id}',
    tag: 'Partner',
    summary: 'Delete a customer for testing',
    description:
      'For partners. Deletes for good a customer created with `sandbox: true`, with everything it holds (its documents in the test environment, sequences, certificate, webhook). A real customer cannot be deleted — deactivate it with `PATCH`: its fiscal records are kept (409).',
    partnerOnly: true,
    success: { status: 204, description: 'Deleted.' },
  },
  {
    method: 'delete',
    path: '/partner/organizations/{id}/link',
    tag: 'Partner',
    summary: 'Stop managing a linked Organization',
    description:
      'For partners. Ends the link with an Organization that existed before you managed it (`linkedAt`): it goes back to its owner with its users, certificate, sequences and documents, and you can no longer act for it. What it owes for its days and extra transactions with you goes on your next charge. 409 for an Organization you provisioned: deactivate it with `PATCH`.',
    partnerOnly: true,
    success: { status: 204, description: 'Unlinked.' },
  },
  {
    method: 'post',
    path: '/partner/link-requests',
    tag: 'Partner',
    summary: 'Ask to manage an Organization that already exists',
    description:
      'For partners. When provisioning a customer answers 409 because its RNC already has an Organization, ask its owner to link it to you. The owner gets an email, signs in to BillingSoft and approves or rejects it within 7 days; asking again renews the request. Once approved, the Organization is one of your customers: act for it with the `BillingSoft-Organization` header and register your webhook. It keeps its users, certificate, certification, sequences and documents; its own API keys stop working while it is linked. You pay for its plan from the end of the term it had already paid. 404 if no active Organization has the RNC; 409 if another partner manages it, it is locked, or it cannot be linked.',
    partnerOnly: true,
    body: createLinkRequestSchema,
    success: { status: 201, schema: linkRequestResponseSchema, description: 'The request.' },
    example: EXAMPLES.linkRequest,
  },
  {
    method: 'get',
    path: '/partner/link-requests/{id}',
    tag: 'Partner',
    summary: 'Follow a link request',
    description:
      'For partners. `status` is `pending`, `approved` (with the `organizationId` you now act for), `rejected`, `canceled` or `expired`.',
    partnerOnly: true,
    success: { status: 200, schema: linkRequestResponseSchema, description: 'The request.' },
  },
  {
    method: 'delete',
    path: '/partner/link-requests/{id}',
    tag: 'Partner',
    summary: 'Withdraw a link request',
    description: 'For partners. 409 if it was already answered.',
    partnerOnly: true,
    success: { status: 204, description: 'Withdrawn.' },
  },
  {
    method: 'get',
    path: '/config/test',
    tag: 'Account',
    summary: 'Check the API key',
    description:
      'Which Organization the key acts for, its DGII environment and whether it can sign and number documents.',
    success: { status: 200, schema: apiConfigTestResponseSchema, description: 'The key works.' },
  },
  {
    method: 'get',
    path: '/directory',
    tag: 'Account',
    summary: 'Look up an electronic issuer in DGII’s directory',
    query: [
      {
        name: 'rnc',
        description: 'The issuer’s RNC (9 digits) or cédula (11).',
        required: true,
      },
    ],
    success: {
      status: 200,
      schema: apiDirectoryResponseSchema,
      description: 'The entry; 404 if not listed.',
    },
  },
];
