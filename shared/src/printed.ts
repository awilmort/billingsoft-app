import { z } from 'zod';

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
  /** The line's ITBIS, for taxed lines: its amount at its rate, rounded half up. */
  itbis: z.string().optional(),
  amount: z.string(),
});
export type PrintedLine = z.infer<typeof printedLineSchema>;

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
  totals: z.object({
    taxed: z.string().optional(),
    exempt: z.string().optional(),
    itbis: z.string().optional(),
    total: z.string(),
    itbisWithheld: z.string().optional(),
    isrWithheld: z.string().optional(),
  }),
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
