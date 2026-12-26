import { z } from 'zod';
import { ADJUSTMENT_KINDS, otherCurrencySchema } from './ecf';

/**
 * What the printed representation of an issued document shows, read from its signed XML
 * (BILLINGSOFT_ARCHITECTURE.md §6.1): the PDF is drawn from it, and `GET /v1/documents/{id}/print`
 * gives it to a point of sale that prints its own receipts (a thermal printer, say). Amounts are
 * written as the XML states them, and dates as DGII prints them (`dd-MM-yyyy`).
 */
export const printedLineSchema = z.object({
  quantity: z.string(),
  /** Printed as "E" beside the description. */
  exempt: z.boolean(),
  name: z.string(),
  unitPrice: z.string(),
  /**
   * The line's ITBIS, for taxed lines, rounded half up: its amount at its rate, or the part of its
   * amount that is ITBIS when the document's prices include it.
   */
  itbis: z.string().optional(),
  /** What the line's discount takes off and its surcharge adds, when it has them. */
  discount: z.string().optional(),
  surcharge: z.string().optional(),
  /** The line's amount: quantity × unit price, less the discount, plus the surcharge. */
  amount: z.string(),
});
export type PrintedLine = z.infer<typeof printedLineSchema>;

export const printedAdjustmentSchema = z.object({
  kind: z.enum(ADJUSTMENT_KINDS),
  description: z.string(),
  amount: z.string(),
});
export type PrintedAdjustment = z.infer<typeof printedAdjustmentSchema>;

export const printedDocumentSchema = z.object({
  /** The type in words, as DGII requires. */
  typeName: z.string(),
  encf: z.string(),
  /** `dd-MM-yyyy`, where the type's ranges expire. */
  sequenceExpiresOn: z.string().optional(),
  /** What a note modifies, and why in words. */
  reference: z.object({ ncf: z.string(), modification: z.string() }).optional(),
  issuer: z.object({
    tradeName: z.string().optional(),
    razonSocial: z.string(),
    rnc: z.string(),
    address: z.string(),
  }),
  /** `dd-MM-yyyy`. */
  issuedOn: z.string(),
  buyer: z
    .object({
      razonSocial: z.string().optional(),
      rnc: z.string().optional(),
      foreignId: z.string().optional(),
    })
    .optional(),
  lines: z.array(printedLineSchema),
  /** The prices of the lines include ITBIS: the print says so. */
  pricesIncludeTax: z.boolean(),
  /** The global discounts and surcharges, with their amounts (net of ITBIS). */
  adjustments: z.array(printedAdjustmentSchema),
  totals: z.object({
    taxed: z.string().optional(),
    exempt: z.string().optional(),
    itbis: z.string().optional(),
    /** The legal tip, which is not ITBIS-taxed and is not the business's income. */
    legalTip: z.string().optional(),
    total: z.string(),
    itbisWithheld: z.string().optional(),
    isrWithheld: z.string().optional(),
  }),
  /** The amounts in the other currency the document also states, when it states one. */
  otherCurrency: otherCurrencySchema.optional(),
  /** The legend of a document issued in contingency, which the print must carry. */
  contingencyLegend: z.string().optional(),
  /** Printed under the QR code. */
  securityCode: z.string(),
  /** `dd-MM-yyyy HH:mm:ss`. */
  signedAt: z.string(),
  /** What the QR code holds: the URL at which anyone can ask DGII whether the document is valid. */
  timbreUrl: z.string(),
});
export type PrintedDocument = z.infer<typeof printedDocumentSchema>;

/** `GET /v1/documents/{id}/print`. */
export const printedDocumentResponseSchema = z.object({ print: printedDocumentSchema });
export type PrintedDocumentResponse = z.infer<typeof printedDocumentResponseSchema>;
