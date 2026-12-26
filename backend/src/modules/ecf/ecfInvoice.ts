import {
  ADJUSTMENT_DESCRIPTION_MAX,
  ADJUSTMENT_KINDS,
  ADJUSTMENT_MODES,
  currencySchema,
  DGII_EMAIL_PATTERN,
  ECF_TYPE_RULES,
  ecfTypeSchema,
  INCOME_TYPES,
  LINE_KINDS,
  LINE_TAXES,
  MAX_ADJUSTMENTS,
  maxPercent,
  MODIFICATIONS,
  rncSchema,
  XML_INVALID_CHARACTERS,
  type Modification,
  type Presence,
} from '@billingsoft/shared';
import { z } from 'zod';
import { computeTotals, EXEMPT_INDICATOR, indicatorOf } from './totals';

/**
 * The normalized internal invoice that e-CF XML is generated from (BILLINGSOFT_ARCHITECTURE.md
 * §4.2): what a document of any of DGII's ten types says, in BillingSoft's terms; ecfXml.ts turns
 * it into DGII's tags. One model serves every type: what each type requires, admits or forbids is
 * checked against its rules (shared/src/ecfTypes.ts). Amounts are decimal strings, never numbers,
 * so no binary float ever touches money. Every amount of an invoice is in Dominican pesos (DOP); one
 * that states another currency (`OtraMoneda`) has its amounts in it computed from those.
 */

// Its vocabulary (income types, line taxes and kinds, modifications, currencies) and the rules of
// each type are shared with the API's contracts.

/** An `ALFANUM` field of DGII's: trimmed, non-empty, at most `max` characters. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !XML_INVALID_CHARACTERS.test(value), 'contains a control character');

/** DGII's own e-mail pattern (`CorreoValidationType`). */
const email = z.string().trim().max(80).regex(DGII_EMAIL_PATTERN, 'is not a valid e-mail address');

/** A non-negative decimal with up to 16 integer digits and `decimals` decimals, as DGII allows. */
const decimal = (decimals: number) =>
  z
    .string()
    .regex(
      new RegExp(`^\\d{1,16}(\\.\\d{1,${decimals}})?$`),
      `must be a decimal with up to ${decimals} decimals`,
    );

/** Whether a decimal string is above zero. */
const isPositive = (value: string) => /[1-9]/.test(value);

/** A calendar date, `YYYY-MM-DD` (time zones do not apply to fiscal dates). */
const calendarDate = z.iso.date();

/**
 * Any series of NCF a document may reference: electronic (`E`, 13 characters), paper (`B`, 11) or
 * the older paper series `A` and `P` (19), as "Informe Técnico e-CF" (note 44) lists them.
 */
const ncf = z
  .string()
  .regex(
    /^(E\d{12}|B\d{10}|[AP]\d{18})$/,
    'must be an NCF: E (13 characters), B (11), A or P (19)',
  );

/**
 * The discount or surcharge of one line (`DescuentoMonto`, `RecargoMonto`): a percentage of the
 * line's amount, or an amount in the invoice's price terms.
 */
const lineAdjustmentSchema = z.object({
  mode: z.enum(ADJUSTMENT_MODES),
  value: decimal(2).refine(isPositive, 'must be greater than zero'),
});

const lineSchema = z.object({
  name: text(80),
  description: text(1000).optional(),
  kind: z.enum(LINE_KINDS),
  quantity: decimal(2).refine(isPositive, 'must be greater than zero'),
  /** Before ITBIS. */
  unitPrice: decimal(4),
  tax: z.enum(LINE_TAXES),
  /**
   * What the payer withholds on this line as withholding agent (`Retencion`): the buyer, or the
   * issuer itself on a purchase (41) or a payment abroad (47). ITBIS and income tax, as amounts:
   * the rates depend on the legal case, so the caller states the amounts.
   */
  withholding: z.object({ itbis: decimal(2).optional(), isr: decimal(2).optional() }).optional(),
  /** The legal tip (additional tax 001) is charged on this line. */
  legalTip: z.boolean().optional(),
  /** Taken off this line's amount; at most that amount. */
  discount: lineAdjustmentSchema.optional(),
  /** Added to this line's amount. */
  surcharge: lineAdjustmentSchema.optional(),
});

/** A global discount or surcharge (`DescuentoORecargo`); its rules are checked with the invoice's. */
const adjustmentSchema = z.object({
  kind: z.enum(ADJUSTMENT_KINDS),
  description: text(ADJUSTMENT_DESCRIPTION_MAX),
  /** The tax category of the lines it affects (`IndicadorFacturacionDescuentooRecargo`). */
  tax: z.enum(LINE_TAXES),
  mode: z.enum(ADJUSTMENT_MODES),
  /** A percentage (`ValorDescuentooRecargo`), or an amount (`MontoDescuentooRecargo`). */
  value: decimal(2).refine(isPositive, 'must be greater than zero'),
});

type Issue = (path: (string | number)[], message: string) => void;

/**
 * What the legal tip, the prices that include ITBIS and the discounts and surcharges may be, per
 * "Formato e-CF" and the law (docs/DOCUMENT_CHARGES_PLAN.md says where each rule comes from).
 */
function checkCharges(
  invoice: {
    type: z.infer<typeof ecfTypeSchema>;
    payment: { type: string };
    pricesIncludeTax?: boolean;
    adjustments?: z.infer<typeof adjustmentSchema>[];
    lines: z.infer<typeof lineSchema>[];
  },
  issue: Issue,
): void {
  const { type, lines, pricesIncludeTax, adjustments = [] } = invoice;
  const rules = ECF_TYPE_RULES[type];
  const taxes = new Set(lines.map((line) => line.tax));
  const tipped = lines.flatMap((line, index) => (line.legalTip ? [index] : []));

  if (pricesIncludeTax && !rules.pricesIndicator) {
    issue(['pricesIncludeTax'], `does not apply to type ${type}`);
  }

  for (const index of tipped) {
    const path = ['lines', index, 'legalTip'];
    if (!rules.additionalTaxes) issue(path, `does not apply to type ${type}`);
    // DGII's formula divides by "ITBIS tasa 1" when prices include ITBIS.
    else if (pricesIncludeTax && lines[index]!.tax !== 'itbis18') {
      issue(path, 'must be on a line taxed at ITBIS 18% when prices include ITBIS');
    }
  }
  // Reglamento 258-93, art. 49: no tip is charged on what is offered free.
  if (tipped.length > 0 && invoice.payment.type === 'free') {
    issue(['payment', 'type'], 'cannot be free on a document with the legal tip');
  }

  if (adjustments.length > 0 && !rules.adjustments) {
    issue(['adjustments'], `does not apply to type ${type}`);
  }
  // A line's own discount and surcharge belong to the same format section as the global ones.
  const adjustedLines = lines.flatMap((line, index) =>
    line.discount || line.surcharge ? [index] : [],
  );
  for (const index of adjustedLines) {
    for (const kind of ADJUSTMENT_KINDS) {
      const adjustment = lines[index]![kind];
      if (!adjustment) continue;
      const path = ['lines', index, kind];
      if (!rules.adjustments) issue(path, `does not apply to type ${type}`);
      else if (adjustment.mode === 'percent' && Number(adjustment.value) > maxPercent(kind)) {
        issue([...path, 'value'], `cannot exceed ${maxPercent(kind)}%`);
      }
    }
  }
  adjustments.forEach((adjustment, index) => {
    const path = ['adjustments', index];
    if (!taxes.has(adjustment.tax)) issue([...path, 'tax'], 'names a tax category no line has');
    if (adjustment.mode === 'percent') {
      const limit = maxPercent(adjustment.kind);
      if (Number(adjustment.value) > limit) issue([...path, 'value'], `cannot exceed ${limit}%`);
    } else if (taxes.size > 1) {
      // "Formato e-CF", section D: with several tax categories the value is a percentage.
      issue([...path, 'mode'], 'must be a percentage when lines have several tax categories');
    }
  });
  // DGII spreads a global discount over the lines by their share of the items: one tax category
  // keeps that unambiguous.
  if (tipped.length > 0 && adjustments.length > 0 && taxes.size > 1) {
    issue(
      ['adjustments'],
      'cannot be combined with the legal tip when lines have several tax categories',
    );
  }

  // An adjustment naming a category no line has is already refused; amounts need valid ones.
  if (adjustments.some((adjustment) => !taxes.has(adjustment.tax))) return;
  if (tipped.length === 0 && adjustments.length === 0 && adjustedLines.length === 0) return;
  const totals = computeTotals(lines, { pricesIncludeTax, adjustments });
  // A discount is at most its line's amount: a surcharge on the line does not pay for it.
  for (const index of adjustedLines) {
    const { discount, gross } = totals.lines[index]!;
    if (discount?.gt(gross)) issue(['lines', index, 'discount', 'value'], 'cannot exceed the line');
  }
  const negative = new Set([
    ...totals.itbisRates.filter(({ base }) => base.lt(0)).map(({ indicator }) => indicator),
    ...(totals.exemptTotal?.lt(0) ? [EXEMPT_INDICATOR] : []),
  ]);
  const overdrawn = adjustments.findIndex(({ tax }) => negative.has(indicatorOf(tax)));
  if (overdrawn >= 0)
    issue(['adjustments', overdrawn, 'value'], 'takes its tax category below zero');
  if (totals.legalTip?.lte(0)) {
    issue(['lines', tipped[0]!, 'legalTip'], 'comes to nothing: the tip is below DOP 0.01');
  }
}

export const ecfInvoiceSchema = z
  .object({
    type: ecfTypeSchema,
    /** The e-NCF allocated to this document, e.g. `E310000000001`. */
    encf: z.string().regex(/^E\d{12}$/, 'must be an e-NCF: E, the type, and 10 digits'),
    /** Expiry of the e-NCF's range (`FechaVencimientoSecuencia`), on types whose ranges expire. */
    sequenceExpiresOn: calendarDate.optional(),
    issuedOn: calendarDate,
    /** When the document is signed (`FechaHoraFirma`): set by whoever signs it right after. */
    signedAt: z.date(),
    incomeType: z.enum(INCOME_TYPES).optional(),
    /** The currency the amounts are also stated in (`OtraMoneda`), which every type admits. */
    currency: currencySchema.optional(),
    payment: z.discriminatedUnion('type', [
      z.object({ type: z.literal('cash') }),
      z.object({ type: z.literal('credit'), dueOn: calendarDate }),
      z.object({ type: z.literal('free') }),
    ]),
    /** The unit prices include ITBIS (`IndicadorMontoGravado` 1); by default they exclude it. */
    pricesIncludeTax: z.boolean().optional(),
    /** Global discounts and surcharges, each on one tax category. */
    adjustments: z.array(adjustmentSchema).max(MAX_ADJUSTMENTS).optional(),
    issuer: z.object({
      rnc: rncSchema,
      tradeName: text(150).optional(),
      razonSocial: text(150),
      /** Mandatory for the issuer (`DireccionEmisor`), unlike the buyer's. */
      address: text(100),
      email: email.optional(),
    }),
    /** The counterparty (`Comprador`); on a purchase (type 41), the seller. */
    buyer: z
      .object({
        rnc: rncSchema.optional(),
        /** A foreigner's identification, instead of an RNC (`IdentificadorExtranjero`). */
        foreignId: text(20).optional(),
        razonSocial: text(150).optional(),
        address: text(100).optional(),
        email: email.optional(),
      })
      .optional(),
    lines: z.array(lineSchema).min(1).max(1000),
    /** The document this one modifies or replaces (`InformacionReferencia`). */
    reference: z
      .object({
        /** Its NCF (`NCFModificado`): electronic or paper. */
        ncf,
        /** Its issue date (`FechaNCFModificado`). */
        issuedOn: calendarDate,
        modification: z.enum(Object.keys(MODIFICATIONS) as [Modification, ...Modification[]]),
        /** Why, in words (`RazonModificacion`). */
        reason: text(90).optional(),
        /**
         * The RNC that issued it, when not this issuer's: one dissolved, merged or split into it
         * (`RNCOtroContribuyente`).
         */
        otherTaxpayerRnc: rncSchema.optional(),
      })
      .optional(),
  })
  .superRefine((invoice, ctx) => {
    const { type } = invoice;
    const rules = ECF_TYPE_RULES[type];
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    /** Present when `presence` requires it, absent when it forbids it. */
    const check = (path: (string | number)[], presence: Presence, value: unknown) => {
      if (presence === 'required' && value === undefined) {
        issue(path, `is required on type ${type}`);
      } else if (presence === 'forbidden' && value !== undefined) {
        issue(path, `does not apply to type ${type}`);
      }
    };

    if (invoice.encf.slice(1, 3) !== type) issue(['encf'], `is not a type ${type} e-NCF`);
    check(
      ['sequenceExpiresOn'],
      rules.sequenceExpires ? 'required' : 'forbidden',
      invoice.sequenceExpiresOn,
    );
    check(['incomeType'], rules.incomeType, invoice.incomeType);

    if (invoice.payment.type === 'credit') {
      if (!rules.credit) issue(['payment', 'type'], `cannot be credit on type ${type}`);
      if (invoice.payment.dueOn < invoice.issuedOn) {
        issue(['payment', 'dueOn'], 'is before the issue date');
      }
    }

    invoice.lines.forEach((line, index) => {
      const path = ['lines', index];
      if (!rules.lineTaxes.includes(line.tax)) {
        issue([...path, 'tax'], `must be ${rules.lineTaxes.join(' or ')} on type ${type}`);
      }
      if (!rules.lineKinds.includes(line.kind)) {
        issue([...path, 'kind'], `must be ${rules.lineKinds.join(' or ')} on type ${type}`);
      }
      check([...path, 'withholding'], rules.withholding.lines, line.withholding);
      if (!line.withholding) return;
      check([...path, 'withholding', 'itbis'], rules.withholding.itbis, line.withholding.itbis);
      check([...path, 'withholding', 'isr'], rules.withholding.isr, line.withholding.isr);
      // "Formato e-CF", note 53: an exempt line withholds no ITBIS.
      if (line.tax === 'exempt' && line.withholding.itbis && isPositive(line.withholding.itbis)) {
        issue([...path, 'withholding', 'itbis'], 'must be 0 on an exempt line');
      }
    });

    checkCharges(invoice, issue);

    check(['buyer'], rules.buyer.presence, invoice.buyer);
    if (invoice.buyer) {
      const { buyer } = invoice;
      if (rules.buyer.presence === 'required' && !buyer.razonSocial) {
        issue(['buyer', 'razonSocial'], `is required on type ${type}`);
      }
      if (buyer.rnc && !rules.buyer.ids.includes('rnc')) {
        issue(['buyer', 'rnc'], `does not apply to type ${type}`);
      }
      if (buyer.foreignId && !rules.buyer.ids.includes('foreignId')) {
        issue(['buyer', 'foreignId'], `does not apply to type ${type}`);
      }
      if (buyer.rnc && buyer.foreignId) {
        issue(['buyer', 'foreignId'], 'cannot be given with an RNC');
      }
      if (rules.buyer.idRequired && !buyer.rnc && !buyer.foreignId) {
        issue(['buyer', rules.buyer.ids[0]!], `is required on type ${type}`);
      }
      if (!rules.buyer.contact) {
        if (buyer.email) issue(['buyer', 'email'], `does not apply to type ${type}`);
        if (buyer.address) issue(['buyer', 'address'], `does not apply to type ${type}`);
      }
    }

    check(['reference'], rules.reference.presence, invoice.reference);
    if (invoice.reference) {
      const { reference } = invoice;
      if (!rules.reference.modifications.includes(reference.modification)) {
        issue(
          ['reference', 'modification'],
          `must be ${rules.reference.modifications.join(' or ')} on type ${type}`,
        );
      }
      if (reference.reason && !rules.reference.reason) {
        issue(['reference', 'reason'], `does not apply to type ${type}`);
      }
      if (reference.issuedOn > invoice.issuedOn) {
        issue(['reference', 'issuedOn'], 'is after the issue date');
      }
      // A paper document replaced after a contingency is of the same type, on paper: the e-CF type
      // minus 30 (B01 for a 31, B04 for a 34, B17 for a 47).
      const paperSeries = `B${String(Number(type) - 30).padStart(2, '0')}`;
      if (
        reference.modification === 'replacesContingency' &&
        !reference.ncf.startsWith(paperSeries)
      ) {
        issue(['reference', 'ncf'], `must be a ${paperSeries} NCF, replaced by a type ${type}`);
      }
      if (reference.modification === 'consumerInvoice' && !reference.ncf.startsWith('E32')) {
        issue(['reference', 'ncf'], 'must be a consumer invoice (type 32) e-NCF');
      }
    }
  });

export type EcfInvoice = z.infer<typeof ecfInvoiceSchema>;
export type EcfInvoiceLine = EcfInvoice['lines'][number];

/** The invoice cannot be issued; `issues` say why, by field. */
export class EcfInvoiceError extends Error {
  constructor(readonly issues: { path: string; message: string }[]) {
    super(`Invalid e-CF invoice: ${issues.map((i) => `${i.path} ${i.message}`).join('; ')}`);
    this.name = 'EcfInvoiceError';
  }
}

/** Validates an invoice of any type against its type's rules, or throws `EcfInvoiceError`. */
export function parseEcfInvoice(input: unknown): EcfInvoice {
  const result = ecfInvoiceSchema.safeParse(input);
  if (!result.success) {
    throw new EcfInvoiceError(
      result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }
  return result.data;
}
