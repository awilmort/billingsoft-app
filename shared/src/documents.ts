import { z } from 'zod';
import { ecfTypeSchema, type EcfType } from './dgii';
import {
  ADJUSTMENT_DESCRIPTION_MAX,
  ADJUSTMENT_KINDS,
  ADJUSTMENT_MODES,
  AMOUNTS_IN,
  currencySchema,
  ecfTextSchema,
  INCOME_TYPES,
  LINE_KINDS,
  LINE_TAXES,
  MAX_ADJUSTMENTS,
  maxPercent,
  otherCurrencySchema,
} from './ecf';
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
export const decimalSchema = (decimals: number, message: string) =>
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

/**
 * A discount or surcharge on one line (`DescuentoMonto`, `RecargoMonto`): a `percent` of the line's
 * amount (quantity × unit price), or an `amount`, in the document's price terms (with ITBIS when
 * its prices include it). A blank value, as a form leaves it, states none.
 */
export const lineAdjustmentSchema = z.preprocess(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { value?: unknown }).value === 'string' &&
    (value as { value: string }).value.trim() === ''
      ? undefined
      : value,
  z
    .object({
      mode: z.enum(ADJUSTMENT_MODES),
      value: decimalSchema(2, 'Ingrese un valor con hasta 2 decimales.').refine(
        (value) => /[1-9]/.test(value),
        'El valor debe ser mayor que cero.',
      ),
    })
    .optional(),
);
export type LineAdjustment = NonNullable<z.output<typeof lineAdjustmentSchema>>;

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
  /** Charges the legal tip on this line, or not, whatever the document says (`legalTip`). */
  legalTip: z.boolean().optional(),
  /** Takes this off the line, in the price terms of the document. At most the line's amount. */
  discount: lineAdjustmentSchema,
  /** Adds this to the line, in the price terms of the document. */
  surcharge: lineAdjustmentSchema,
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

/**
 * A global discount or surcharge on the lines of one tax category: a `percent` of what they come
 * to, or an `amount` (as the prices are: with ITBIS when the document's prices include it).
 */
export const adjustmentSchema = z.object({
  kind: z.enum(ADJUSTMENT_KINDS),
  description: ecfTextSchema(ADJUSTMENT_DESCRIPTION_MAX, 'Describa el concepto.'),
  tax: z.enum(LINE_TAXES),
  mode: z.enum(ADJUSTMENT_MODES),
  value: decimalSchema(2, 'Ingrese un valor con hasta 2 decimales.').refine(
    (value) => /[1-9]/.test(value),
    'El valor debe ser mayor que cero.',
  ),
});
export type Adjustment = z.infer<typeof adjustmentSchema>;

const paymentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cash') }),
  z.object({ type: z.literal('credit'), dueOn: calendarDateSchema }),
  z.object({ type: z.literal('free') }),
]);

/**
 * The currency the sale was priced in, when not pesos, its rate, and which of the two the request's
 * amounts are in. A form with all of it blank states none; a part of it alone is refused.
 */
const otherCurrencyRequestSchema = z.preprocess(
  (value) =>
    typeof value === 'object' && value !== null && Object.values(value).every(isBlank)
      ? undefined
      : value,
  currencySchema
    .extend({
      /**
       * `currency`: every amount of the request (prices, discounts, surcharges, withholding and
       * `expectedTotal`) is in this currency, and BillingSoft converts it. By default, `DOP`.
       */
      amountsIn: blankToAbsent(z.enum(AMOUNTS_IN)),
    })
    .optional(),
);

/** What every issued document states, whatever its type. */
export const documentFields = {
  /**
   * Also states the document's amounts in this currency (`OtraMoneda`), computed from the DOP ones
   * at `rate`. The request's amounts are in DOP, or in this currency if `amountsIn` says so.
   */
  currency: otherCurrencyRequestSchema,
  /** `TipoIngresos`: required or refused by the type's rules. */
  incomeType: z.enum(INCOME_TYPES).optional(),
  payment: paymentSchema,
  /** The unit prices include ITBIS (`IndicadorMontoGravado` 1); by default they do not. */
  pricesIncludeTax: z.boolean().optional(),
  /**
   * Charges the legal tip (10%, Código de Trabajo art. 228) on every line that does not say
   * otherwise. Only for what is consumed at the establishment: never for takeout or delivery.
   */
  legalTip: z.boolean().optional(),
  /** Global discounts and surcharges. */
  adjustments: z
    .array(adjustmentSchema)
    .max(
      MAX_ADJUSTMENTS,
      `Un comprobante tiene como máximo ${MAX_ADJUSTMENTS} descuentos o cargos.`,
    )
    .optional(),
  lines: z
    .array(invoiceLineSchema)
    .min(1, 'Agregue al menos una línea.')
    .max(1000, 'Un comprobante tiene como máximo 1,000 líneas.'),
};

/**
 * The lines of a document with its legal-tip default applied: a line that says whether it carries
 * the tip keeps its own answer.
 */
export function linesWithTip<Line extends { legalTip?: boolean }>(document: {
  legalTip?: boolean;
  lines: Line[];
}): (Line & { legalTip: boolean })[] {
  return document.lines.map((line) => ({
    ...line,
    legalTip: line.legalTip ?? document.legalTip ?? false,
  }));
}

const DOES_NOT_APPLY = 'No corresponde a este tipo de comprobante.';

/**
 * What the legal tip, prices with ITBIS and discounts and surcharges may be (docs/DOCUMENT_CHARGES_PLAN.md
 * says where each rule comes from); the engine checks them again, and the amounts that depend on
 * the arithmetic (a base below zero, a tip that rounds to nothing).
 */
function checkCharges(
  document: {
    type: EcfType;
    payment: { type: string };
    pricesIncludeTax?: boolean;
    legalTip?: boolean;
    adjustments?: Adjustment[];
    lines: InvoiceLine[];
  },
  issue: (path: (string | number)[], message: string) => void,
) {
  const rules = ECF_TYPE_RULES[document.type];
  const taxes = new Set(document.lines.map((line) => line.tax));
  const lines = linesWithTip(document);
  const adjustments = document.adjustments ?? [];

  if (document.pricesIncludeTax && !rules.pricesIndicator) {
    issue(['pricesIncludeTax'], DOES_NOT_APPLY);
  }
  let tipped = false;
  lines.forEach((line, index) => {
    if (!line.legalTip) return;
    tipped = true;
    // A line that does not say follows the document: the mistake is the document's.
    const path =
      document.lines[index]!.legalTip === undefined ? ['legalTip'] : ['lines', index, 'legalTip'];
    if (!rules.additionalTaxes) issue(path, DOES_NOT_APPLY);
    else if (document.pricesIncludeTax && line.tax !== 'itbis18') {
      issue(
        path,
        'Con precios que incluyen ITBIS, la propina legal solo aplica a líneas con ITBIS 18%.',
      );
    }
  });
  if (tipped && document.payment.type === 'free') {
    issue(['payment', 'type'], 'Un comprobante gratuito no lleva propina legal.');
  }

  if (adjustments.length > 0 && !rules.adjustments) issue(['adjustments'], DOES_NOT_APPLY);
  // A line's own discount or surcharge is the same format's, so it needs a type that admits it. That
  // a discount is no more than its line is arithmetic, which the engine checks.
  document.lines.forEach((line, index) => {
    for (const kind of ADJUSTMENT_KINDS) {
      const adjustment = line[kind];
      if (!adjustment) continue;
      const path = ['lines', index, kind];
      if (!rules.adjustments) issue(path, DOES_NOT_APPLY);
      else if (adjustment.mode === 'percent' && Number(adjustment.value) > maxPercent(kind)) {
        issue([...path, 'value'], `El porcentaje no puede pasar de ${maxPercent(kind)}%.`);
      }
    }
  });
  adjustments.forEach((adjustment, index) => {
    const path = ['adjustments', index];
    if (!taxes.has(adjustment.tax)) {
      issue([...path, 'tax'], 'Ninguna línea tiene este impuesto.');
    }
    if (adjustment.mode === 'percent') {
      const limit = maxPercent(adjustment.kind);
      if (Number(adjustment.value) > limit) {
        issue([...path, 'value'], `El porcentaje no puede pasar de ${limit}%.`);
      }
    } else if (taxes.size > 1) {
      issue(
        [...path, 'mode'],
        'Con líneas de varios impuestos, el descuento o cargo es un porcentaje.',
      );
    }
  });
  if (tipped && adjustments.length > 0 && taxes.size > 1) {
    issue(
      ['adjustments'],
      'Con propina legal y líneas de varios impuestos no se admiten descuentos ni cargos.',
    );
  }
}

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
    pricesIncludeTax?: boolean;
    legalTip?: boolean;
    adjustments?: Adjustment[];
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
  checkCharges(document, issue);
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
  /** The legal tip is charged on it. */
  legalTip: z.boolean().optional(),
  /** Its discount and surcharge as stated: a percentage as written, an amount as `DescuentoMonto`. */
  discount: lineAdjustmentSchema,
  surcharge: lineAdjustmentSchema,
});
export type IssuedLine = z.infer<typeof issuedLineSchema>;

/**
 * What a document comes to, DOP: the totals of its XML. The legal tip is not ITBIS-taxed and is not
 * the business's income (DGII Consulta Técnica 22): it is collected for the workers.
 */
export const documentTotalsSchema = z.object({
  /** `MontoGravadoTotal`: what ITBIS is charged on, after discounts and surcharges. */
  taxed: z.string().optional(),
  /** `MontoExento`. */
  exempt: z.string().optional(),
  /** `TotalITBIS`. */
  itbis: z.string().optional(),
  /** The legal tip (`MontoImpuestoAdicional`), when the document charges it. */
  legalTip: z.string().optional(),
  /** `MontoTotal`. */
  total: z.string(),
});
export type DocumentTotals = z.infer<typeof documentTotalsSchema>;

/** A discount or surcharge as a document states it, with its amount (net of ITBIS), DOP. */
export const issuedAdjustmentSchema = z.object({
  kind: z.enum(ADJUSTMENT_KINDS),
  description: z.string(),
  tax: z.enum(LINE_TAXES),
  mode: z.enum(ADJUSTMENT_MODES),
  /** The percentage, or the amount (`MontoDescuentooRecargo`). */
  value: z.string(),
  amount: z.string(),
});
export type IssuedAdjustment = z.infer<typeof issuedAdjustmentSchema>;

/**
 * The amounts a document states besides its totals, DOP: each line's, with the discount and the
 * surcharge it carries, and each global discount and surcharge (net of ITBIS).
 */
export const documentAmountsSchema = z.object({
  lines: z.array(
    z.object({
      /** `MontoItem`: the line's quantity × unit price, less its discount, plus its surcharge. */
      amount: z.string(),
      /** `DescuentoMonto`, when the line has a discount: in the document's price terms. */
      discount: z.string().optional(),
      /** `RecargoMonto`, when the line has a surcharge. */
      surcharge: z.string().optional(),
    }),
  ),
  adjustments: z.array(
    z.object({
      kind: z.enum(ADJUSTMENT_KINDS),
      description: z.string(),
      tax: z.enum(LINE_TAXES),
      amount: z.string(),
    }),
  ),
});
export type DocumentAmounts = z.infer<typeof documentAmountsSchema>;

/**
 * What issuing a document would state, without issuing it (`POST /api/invoices/preview`,
 * `POST /v1/documents/preview`): its amounts and totals, validated against the type's rules exactly
 * as issuing validates them. A point of sale shows its customer this, and charges the `total`:
 * with prices that include ITBIS it can differ by a centavo from the sum of the prices, as DGII
 * rounds the base and the ITBIS.
 */
export const documentPreviewSchema = documentAmountsSchema.extend({
  totals: documentTotalsSchema,
  /** When the document states another currency. */
  otherCurrency: otherCurrencySchema.optional(),
});
export type DocumentPreview = z.infer<typeof documentPreviewSchema>;
export const documentPreviewResponseSchema = z.object({ preview: documentPreviewSchema });
export type DocumentPreviewResponse = z.infer<typeof documentPreviewResponseSchema>;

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
  /** Its unit prices include ITBIS. */
  pricesIncludeTax: z.boolean().optional(),
  /** Its global discounts and surcharges, as issued. */
  adjustments: z.array(issuedAdjustmentSchema),
  totals: documentTotalsSchema,
  /** When it states another currency: its amounts in it. */
  otherCurrency: otherCurrencySchema.optional(),
  /**
   * Its lines and adjustments as a request in that currency (`amountsIn: currency`) would write
   * them, to credit it in the currency it was sold in. Absent when some amount, converted back,
   * would not be the document's own: a note then starts from its DOP amounts.
   */
  pricedInOtherCurrency: z
    .object({ lines: z.array(issuedLineSchema), adjustments: z.array(issuedAdjustmentSchema) })
    .optional(),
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
