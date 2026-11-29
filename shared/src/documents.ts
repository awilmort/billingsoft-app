import { z } from 'zod';
import { ecfTypeSchema, type EcfType } from './dgii';
import { ecfTextSchema, INCOME_TYPES, LINE_KINDS, LINE_TAXES } from './ecf';
import { ECF_TYPE_RULES, type Modification, type Presence } from './ecfTypes';
import { blankToAbsent } from './forms';
import { objectIdSchema } from './ids';
import { buyerApprovalSchema } from './received';

/**
 * Contracts of the Organization's issued documents, `/api/documents`, and of issuing them,
 * `/api/invoices` and `/api/documents/:id/notes` (implementation plans 6.1, 8.1;
 * BILLINGSOFT_ARCHITECTURE.md §4.3). Amounts are decimal
 * strings, never numbers.
 */

/**
 * Where a submission to DGII stands: DGII's verdict (`accepted`, `conditionally_accepted`,
 * `rejected`), still `in_process` while it is being polled, or `unresolved` when DGII gave no
 * verdict in time and someone has to look.
 */
export const SUBMISSION_STATUSES = [
  'in_process',
  'accepted',
  'conditionally_accepted',
  'rejected',
  'unresolved',
] as const;
export const submissionStatusSchema = z.enum(SUBMISSION_STATUSES);
export type SubmissionStatus = z.infer<typeof submissionStatusSchema>;

/**
 * `ecf`: the signed e-CF went to Recepción and got a TrackId, polled for its verdict. `rfce`: the
 * summary of a type 32 under DOP 250,000 went to Recepción FC, which answers on receipt.
 */
export const SUBMISSION_ROUTES = ['ecf', 'rfce'] as const;

/**
 * Where a document stands: `signed` and not yet sent; DGII's verdict on its latest submission (from
 * `in_process` to `unresolved`); or `annulled`, its e-NCF cancelled at DGII (ANECF) unsent.
 */
export const DOCUMENT_STATUSES = ['signed', ...SUBMISSION_STATUSES, 'annulled'] as const;
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

/**
 * Statuses of documents no note can modify: one never sent (its e-NCF is cancelled with an ANECF
 * instead), one DGII rejected, which has no fiscal effect, and one whose e-NCF was cancelled.
 */
export const UNMODIFIABLE_STATUSES = [
  'signed',
  'rejected',
  'annulled',
] as const satisfies readonly DocumentStatus[];
export type UnmodifiableStatus = (typeof UNMODIFIABLE_STATUSES)[number];

/** Whether a note may modify a document in `status`. */
export const isModifiable = (status: DocumentStatus): boolean =>
  !(UNMODIFIABLE_STATUSES as readonly DocumentStatus[]).includes(status);

/**
 * The types issued from "Nuevo comprobante" (`POST /api/invoices`): every type but the notes, whose
 * reference to the document they modify is required (shared/src/ecfTypes.ts).
 */
export const INVOICE_TYPES = ['31', '32', '41', '43', '44', '45', '46', '47'] as const;
export type InvoiceType = (typeof INVOICE_TYPES)[number];

/** The notes, issued from the document they modify (`POST /api/documents/:id/notes`). */
export const NOTE_TYPES = ['33', '34'] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

/**
 * Why a note modifies a document. Replacing a paper document issued during a contingency comes with
 * contingency mode (implementation plan 9.1).
 */
export const NOTE_MODIFICATIONS = [
  'void',
  'correctsText',
  'correctsAmounts',
] as const satisfies readonly Modification[];
export type NoteModification = (typeof NOTE_MODIFICATIONS)[number];

/** A non-negative decimal string with up to `decimals` decimals, as DGII allows. */
const decimalSchema = (decimals: number, message: string) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{1,16}(\\.\\d{1,${decimals}})?$`), message);

const calendarDateSchema = z.iso.date('Ingrese una fecha válida.');

const withheldAmountSchema = blankToAbsent(
  decimalSchema(2, 'Ingrese un monto con hasta 2 decimales.'),
);

const isBlank = (value: unknown) =>
  value === undefined || (typeof value === 'string' && value.trim() === '');

/**
 * What a line withholds as withholding agent (`Retencion`): ITBIS and income tax, as amounts, since
 * the rates depend on the legal case. Both blank: it withholds nothing.
 */
const withholdingSchema = z.preprocess(
  (value) =>
    typeof value === 'object' && value !== null && Object.values(value).every(isBlank)
      ? undefined
      : value,
  z.object({ itbis: withheldAmountSchema, isr: withheldAmountSchema }).optional(),
);

export const invoiceLineSchema = z.object({
  name: ecfTextSchema(80, 'Ingrese la descripción del producto o servicio.'),
  kind: z.enum(LINE_KINDS),
  quantity: decimalSchema(2, 'Ingrese una cantidad con hasta 2 decimales.').refine(
    (value) => /[1-9]/.test(value),
    'La cantidad debe ser mayor que cero.',
  ),
  /** Before ITBIS. */
  unitPrice: decimalSchema(4, 'Ingrese un precio con hasta 4 decimales.'),
  tax: z.enum(LINE_TAXES),
  withholding: withholdingSchema,
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

const paymentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cash') }),
  z.object({ type: z.literal('credit'), dueOn: calendarDateSchema }),
  z.object({ type: z.literal('free') }),
]);

/** What every issued document states, whatever its type. */
export const documentFields = {
  /** `TipoIngresos`: required or refused by the type's rules. */
  incomeType: z.enum(INCOME_TYPES).optional(),
  payment: paymentSchema,
  lines: z
    .array(invoiceLineSchema)
    .min(1, 'Agregue al menos una línea.')
    .max(1000, 'Un comprobante tiene como máximo 1,000 líneas.'),
};

const DOES_NOT_APPLY = 'No corresponde a este tipo de comprobante.';

/**
 * Checks a document's fields against its type's rules (shared/src/ecfTypes.ts), in the user's
 * terms, so that the form and the API refuse what the engine would. What depends on the buyer
 * (which identification, from which total) is checked where the buyer is known: the API.
 */
export function checkTypeRules(
  document: {
    type: EcfType;
    incomeType?: string;
    payment: { type: string };
    lines: InvoiceLine[];
  },
  ctx: z.RefinementCtx,
) {
  const rules = ECF_TYPE_RULES[document.type];
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: 'custom', path, message });
  /** Present when `presence` requires it (else `required`), absent when it forbids it. */
  const check = (
    path: (string | number)[],
    presence: Presence | 'required',
    value: unknown,
    required: string,
  ) => {
    if (presence === 'required' && value === undefined) issue(path, required);
    else if (presence === 'forbidden' && value !== undefined) issue(path, DOES_NOT_APPLY);
  };

  check(['incomeType'], rules.incomeType, document.incomeType, 'Elija el tipo de ingreso.');
  if (document.payment.type === 'credit' && !rules.credit) {
    issue(['payment', 'type'], 'Este tipo de comprobante no admite pago a crédito.');
  }
  document.lines.forEach((line, index) => {
    const path = ['lines', index];
    if (!rules.lineTaxes.includes(line.tax)) issue([...path, 'tax'], DOES_NOT_APPLY);
    if (!rules.lineKinds.includes(line.kind)) issue([...path, 'kind'], DOES_NOT_APPLY);
    const { withholding } = line;
    check(
      [...path, 'withholding'],
      rules.withholding.lines,
      withholding,
      'Indique lo retenido en esta línea.',
    );
    if (!withholding || rules.withholding.lines === 'forbidden') return;
    const { itbis, isr } = rules.withholding;
    check(
      [...path, 'withholding', 'itbis'],
      itbis,
      withholding.itbis,
      'Indique el ITBIS retenido.',
    );
    check([...path, 'withholding', 'isr'], isr, withholding.isr, 'Indique el ISR retenido.');
    // "Formato e-CF", note 53.
    if (line.tax === 'exempt' && withholding.itbis && /[1-9]/.test(withholding.itbis)) {
      issue([...path, 'withholding', 'itbis'], 'Una línea exenta no retiene ITBIS.');
    }
  });
}

/**
 * `POST /api/invoices` — issues a document of any type but a note, dated today, and sends it to
 * DGII. The issuer is the Organization; the e-NCF comes from its ranges; the buyer is one of its
 * customers, required when the type names one, refused when it has none (43), optional on 47.
 */
export const issueInvoiceRequestSchema = z
  .object({
    type: z.enum(INVOICE_TYPES),
    customerId: blankToAbsent(objectIdSchema),
    ...documentFields,
  })
  .superRefine((invoice, ctx) => {
    checkTypeRules(invoice, ctx);
    const { presence } = ECF_TYPE_RULES[invoice.type].buyer;
    if (presence === 'required' && !invoice.customerId) {
      ctx.addIssue({ code: 'custom', path: ['customerId'], message: 'Seleccione un cliente.' });
    } else if (presence === 'forbidden' && invoice.customerId) {
      ctx.addIssue({
        code: 'custom',
        path: ['customerId'],
        message: 'Este tipo de comprobante no lleva cliente.',
      });
    }
  });
export type IssueInvoiceRequest = z.input<typeof issueInvoiceRequestSchema>;
export type IssueInvoice = z.output<typeof issueInvoiceRequestSchema>;

/**
 * `POST /api/documents/:id/notes` — issues a debit (33) or credit (34) note on one of the
 * Organization's documents, dated today, and sends it to DGII. Its buyer is the document's, and a
 * credit note cannot credit more than the document has left (`creditable`).
 */
export const issueNoteRequestSchema = z
  .object({
    type: z.enum(NOTE_TYPES),
    modification: z.enum(NOTE_MODIFICATIONS),
    /** `RazonModificacion`. */
    reason: blankToAbsent(ecfTextSchema(90, 'Indique el motivo.')),
    ...documentFields,
  })
  .superRefine(checkTypeRules);
export type IssueNoteRequest = z.input<typeof issueNoteRequestSchema>;
export type IssueNote = z.output<typeof issueNoteRequestSchema>;

export const documentSummarySchema = z.object({
  id: z.string(),
  type: ecfTypeSchema,
  encf: z.string(),
  /** `YYYY-MM-DD`. */
  issuedOn: z.string(),
  buyerName: z.string().optional(),
  buyerRnc: z.string().optional(),
  buyerForeignId: z.string().optional(),
  /** The NCF of the document it modifies, e.g. a note's. */
  referencedNcf: z.string().optional(),
  /** The integrator's own identifier for it (a POS ticket number), when it sent one. */
  externalRef: z.string().optional(),
  /** `MontoTotal`, DOP. */
  total: z.string(),
  status: documentStatusSchema,
  createdAt: z.iso.datetime(),
  /** Issued in contingency (implementation plan 9.1): its print carries the contingency legend. */
  contingency: z.boolean().optional(),
});
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

/** A line as an issued document states it (its XML), in the terms of `invoiceLineSchema`. */
export const issuedLineSchema = z.object({
  name: z.string(),
  kind: z.enum(LINE_KINDS),
  quantity: z.string(),
  unitPrice: z.string(),
  tax: z.enum(LINE_TAXES),
  withholding: z.object({ itbis: z.string().optional(), isr: z.string().optional() }).optional(),
});
export type IssuedLine = z.infer<typeof issuedLineSchema>;

/** One transmission to DGII and its latest answer. */
export const submissionSchema = z.object({
  route: z.enum(SUBMISSION_ROUTES),
  trackId: z.string().optional(),
  status: submissionStatusSchema,
  messages: z.array(z.object({ code: z.string().optional(), message: z.string() })),
  submittedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().optional(),
});
export type Submission = z.infer<typeof submissionSchema>;

export const documentDetailSchema = documentSummarySchema.extend({
  /** The first six characters of its signature, printed under its QR. */
  securityCode: z.string(),
  /** DGII's file name, which its XML downloads as. */
  fileName: z.string(),
  /** Oldest first. */
  submissions: z.array(submissionSchema),
  /** The buyer's commercial approval or rejection, once it sent one (implementation plan 7.1). */
  buyerApproval: buyerApprovalSchema.optional(),
  /** `TipoIngresos`, on the types that state it. */
  incomeType: z.enum(INCOME_TYPES).optional(),
  /** As issued: where a note on it starts. */
  lines: z.array(issuedLineSchema),
  /** The document it modifies, when that is one of the Organization's own. */
  referencedDocumentId: z.string().optional(),
  /** The notes issued on it, oldest first. */
  notes: z.array(
    documentSummarySchema.pick({
      id: true,
      type: true,
      encf: true,
      issuedOn: true,
      total: true,
      status: true,
    }),
  ),
  /** What credit notes may still credit on it, DOP: its total less the credit notes in effect. */
  creditable: z.string(),
});
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

/**
 * `GET /api/documents?page=&…` and `GET /api/documents/export?…`: which documents, every one when
 * nothing is given. `q` is part of an e-NCF.
 */
export const documentFiltersSchema = z
  .object({
    type: ecfTypeSchema.optional(),
    status: documentStatusSchema.optional(),
    customerId: objectIdSchema.optional(),
    /** Issued on or after this day. */
    from: calendarDateSchema.optional(),
    /** Issued on or before this day. */
    to: calendarDateSchema.optional(),
    q: blankToAbsent(z.string().trim().max(13, 'Un e-NCF tiene 13 caracteres.')),
    /** The integrator's own identifier, exactly (the API's: find a ticket whose answer was lost). */
    externalRef: blankToAbsent(z.string().trim().max(100)),
  })
  .refine((filters) => !(filters.from && filters.to && filters.from > filters.to), {
    path: ['to'],
    message: 'La fecha final no puede ser anterior a la inicial.',
  });
export type DocumentFilters = z.output<typeof documentFiltersSchema>;

/** `GET /api/documents?page=&…` — newest first. */
export const documentListResponseSchema = z.object({
  documents: z.array(documentSummarySchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type DocumentListResponse = z.infer<typeof documentListResponseSchema>;

/** `GET /api/documents/:id`, `POST /api/documents/:id/submit`. */
export const documentResponseSchema = z.object({ document: documentDetailSchema });
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

/**
 * `POST /api/invoices` and `POST /api/documents/:id/notes` (201). The document is issued and signed
 * whatever happens next; when DGII could not be reached it stays `signed`, `dgiiError` says why,
 * and `POST /api/documents/:id/submit` sends it again.
 */
export const issueDocumentResponseSchema = z.object({
  document: documentDetailSchema,
  dgiiError: z.string().optional(),
});
export type IssueDocumentResponse = z.infer<typeof issueDocumentResponseSchema>;
