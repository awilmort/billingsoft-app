import {
  annulSequencesRequestSchema,
  annulSequencesResponseSchema,
  apiConfigTestResponseSchema,
  apiDirectoryResponseSchema,
  apiDocumentDetailResponseSchema,
  apiDocumentRequestSchema,
  apiDocumentResponseSchema,
  type DocumentRoute,
} from '@billingsoft/shared';
import type { z } from 'zod';

/**
 * The public API's operations (implementation plan 11; BILLINGSOFT_ARCHITECTURE.md §6.1) — one
 * table, from which the OpenAPI document is generated, so every route is documented with the very
 * schemas that validate it (a test fails when a route is not in this table, or the reverse).
 */
export interface Operation {
  method: 'get' | 'post';
  /** OpenAPI path syntax: `/documents/{id}`. */
  path: string;
  tag: 'Documents' | 'Sequences' | 'Account';
  summary: string;
  description?: string;
  /** The JSON body. */
  body?: z.ZodType;
  /** A query parameter. */
  query?: { name: string; description: string; required: boolean };
  /** Sends and requires an `Idempotency-Key`. */
  idempotent?: boolean;
  /** The success status and the JSON body answered (absent for a file). */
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
  other: {
    type: '43',
    payment: { type: 'cash' },
    lines: [{ name: 'Peaje', kind: 'service', quantity: '2', unitPrice: '100.00', tax: 'exempt' }],
  },
  annul: { ranges: [{ documentType: '31', from: 90, to: 100 }] },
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
      'The document is issued, signed and sent to DGII. `status` follows DGII (`in_process`, then a verdict); if DGII could not be reached it stays `signed`, `dgiiError` says why, and BillingSoft sends it again. A repeated Idempotency-Key answers 200 with the original body.',
  },
  example: EXAMPLES[route],
});

export const OPERATIONS: readonly Operation[] = [
  documentOperation(
    'invoices',
    'Issue an invoice',
    'A credit-fiscal invoice (31) or a consumer invoice (32). A consumer invoice under DOP 250,000 reaches DGII as its summary (RFCE).',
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
    query: {
      name: 'rnc',
      description: 'The issuer’s RNC (9 digits) or cédula (11).',
      required: true,
    },
    success: {
      status: 200,
      schema: apiDirectoryResponseSchema,
      description: 'The entry; 404 if not listed.',
    },
  },
];
