import type { EcfType } from './dgii';
import type { LineKind, LineTax } from './ecf';

/**
 * What DGII requires of each e-CF type (BILLINGSOFT_ARCHITECTURE.md §3.1–3.2). DGII publishes one
 * format for all ten types: the same sections and fields, in the same order ("Formato e-CF" v1.0
 * §2, "Los documentos electrónicos tienen un formato único"; checked against all ten XSDs). The
 * types differ only in which fields each requires, admits or forbids, and that difference is data,
 * here: the engine's validation and generation (backend/src/modules/ecf) read it and never branch
 * on a type, and so do the dashboard's forms and the API's contracts, which is why it is shared.
 *
 * Every entry follows the "Formato e-CF" obligation codes (0 forbidden, 1 required, 2 conditional,
 * 3 optional) and the type's XSD, which agree but where noted.
 */

/** Why a document references another, and DGII's `CodigoModificacion` for it. */
export const MODIFICATIONS = {
  /** Voids the referenced document. Notes only, as are the two corrections. */
  void: 1,
  correctsText: 2,
  correctsAmounts: 3,
  /** Replaces a paper document issued during a contingency (BILLINGSOFT_ARCHITECTURE.md §3.7). */
  replacesContingency: 4,
  /** A type 31 referencing the consumer invoice (type 32) it supersedes. */
  consumerInvoice: 5,
} as const;
export type Modification = keyof typeof MODIFICATIONS;

/** DGII's consumer-invoice threshold (DOP): a type 32 from this total must identify its buyer. */
export const CONSUMER_INVOICE_THRESHOLD = 250_000;

/** Whether a field must, may or must not appear on a type. */
export type Presence = 'required' | 'optional' | 'forbidden';

export interface EcfTypeRules {
  /** Its name in words, as a printed document states it ("Formato e-CF" §1). */
  name: string;
  /** Its e-NCF ranges expire, and the document says when (`FechaVencimientoSecuencia`). */
  sequenceExpires: boolean;
  /** `TipoIngresos`. Required on 33 and 34 by the format, though their XSDs admit its absence. */
  incomeType: 'required' | 'forbidden';
  /** It can be sold on credit with a due date (`FechaLimitePago`). */
  credit: boolean;
  /** It says whether its prices include ITBIS (`IndicadorMontoGravado`), when a line is taxed. */
  pricesIndicator: boolean;
  /** Its lines may carry additional taxes, the legal tip among them (`TablaImpuestoAdicional`). */
  additionalTaxes: boolean;
  /** It admits global discounts and surcharges (`DescuentosORecargos`). */
  adjustments: boolean;
  /** How its lines may be taxed (`IndicadorFacturacion`). */
  lineTaxes: readonly LineTax[];
  /** What its lines may be (`IndicadorBienoServicio`). */
  lineKinds: readonly LineKind[];
  buyer: {
    /** `Comprador`. A required buyer is named (`RazonSocialComprador`). */
    presence: Presence;
    /** The identifiers it admits: RNC/cédula, or a foreigner's (`IdentificadorExtranjero`). */
    ids: readonly ('rnc' | 'foreignId')[];
    /** One of them is required. */
    idRequired: boolean;
    /** From this total (DOP) up, the buyer must be identified. */
    identifiedFrom?: number;
    /** The format demands `Comprador` even with no buyer: it is then written empty. */
    sectionAlways?: true;
    /** It admits the buyer's e-mail and address (`CorreoComprador`, `DireccionComprador`). */
    contact: boolean;
  };
  /**
   * Withholding by the buyer, on each line (`Retencion`), of ITBIS (`MontoITBISRetenido`) and of
   * income tax (`MontoISRRetenido`).
   */
  withholding: { lines: Presence; itbis: Presence; isr: Presence };
  /** The document it modifies or replaces (`InformacionReferencia`). */
  reference: {
    presence: 'required' | 'optional';
    /** Why it may reference one (`CodigoModificacion`). */
    modifications: readonly Modification[];
    /** It may say why in words (`RazonModificacion`). */
    reason: boolean;
  };
  /**
   * A credit note: it says whether it credits a document over 30 days old (`IndicadorNotaCredito`),
   * and it cannot credit more than that document's total.
   */
  creditNote: boolean;
}

const ALL_TAXES: readonly LineTax[] = ['itbis18', 'itbis16', 'itbis0', 'exempt'];
const ALL_KINDS: readonly LineKind[] = ['good', 'service'];
const NO_WITHHOLDING = { lines: 'forbidden', itbis: 'forbidden', isr: 'forbidden' } as const;
const OPTIONAL_WITHHOLDING = { lines: 'optional', itbis: 'optional', isr: 'optional' } as const;
/** Any type may replace a paper document issued during a contingency. */
const REPLACEMENT_ONLY = {
  presence: 'optional',
  modifications: ['replacesContingency'],
  reason: false,
} as const;
/** Debit and credit notes: they exist to modify a document. */
const NOTE_REFERENCE = {
  presence: 'required',
  modifications: ['void', 'correctsText', 'correctsAmounts', 'replacesContingency'],
  reason: true,
} as const;
/** The buyer of a sale between taxpayers: named, with an RNC. */
const TAXPAYER_BUYER = {
  presence: 'required',
  ids: ['rnc'],
  idRequired: true,
  contact: true,
} as const;
/** The buyer of a note: whatever the document it modifies had. */
const NOTE_BUYER = {
  presence: 'optional',
  ids: ['rnc', 'foreignId'],
  idRequired: false,
  contact: true,
} as const;

/** A sale between taxpayers, or a note on one: the full format. */
const SALE = {
  sequenceExpires: true,
  incomeType: 'required',
  credit: true,
  pricesIndicator: true,
  additionalTaxes: true,
  adjustments: true,
  lineTaxes: ALL_TAXES,
  lineKinds: ALL_KINDS,
  buyer: TAXPAYER_BUYER,
  withholding: NO_WITHHOLDING,
  reference: REPLACEMENT_ONLY,
  creditNote: false,
} as const satisfies Omit<EcfTypeRules, 'name'>;

export const ECF_TYPE_RULES: Record<EcfType, EcfTypeRules> = {
  /** Factura de Crédito Fiscal: a sale to a taxpayer, who may claim its ITBIS. */
  '31': {
    ...SALE,
    name: 'Factura de Crédito Fiscal Electrónica',
    withholding: OPTIONAL_WITHHOLDING,
    // A credit invoice may reference the consumer invoice it supersedes (code 5).
    reference: { ...REPLACEMENT_ONLY, modifications: ['replacesContingency', 'consumerInvoice'] },
  },
  /**
   * Factura de Consumo: a sale to a final consumer. Its buyer may be anonymous below DOP 250,000
   * (and is named only if it wishes), but its `Comprador` section is mandatory, empty if need be.
   */
  '32': {
    ...SALE,
    name: 'Factura de Consumo Electrónica',
    sequenceExpires: false,
    buyer: {
      presence: 'optional',
      ids: ['rnc', 'foreignId'],
      idRequired: false,
      identifiedFrom: CONSUMER_INVOICE_THRESHOLD,
      sectionAlways: true,
      contact: true,
    },
  },
  /** Nota de Débito: charges more on a document already issued (interest, freight…). */
  '33': {
    ...SALE,
    name: 'Nota de Débito Electrónica',
    buyer: NOTE_BUYER,
    withholding: OPTIONAL_WITHHOLDING,
    reference: NOTE_REFERENCE,
  },
  /** Nota de Crédito: the only way to void or correct a document already sent. */
  '34': {
    ...SALE,
    name: 'Nota de Crédito Electrónica',
    sequenceExpires: false,
    buyer: NOTE_BUYER,
    withholding: OPTIONAL_WITHHOLDING,
    reference: NOTE_REFERENCE,
    creditNote: true,
  },
  /**
   * Compras: issued by the buyer when purchasing from someone not registered as a taxpayer, whom it
   * names as the "buyer" (`Comprador`). Every line says what the issuer withholds.
   */
  '41': {
    ...SALE,
    name: 'Compras Electrónico',
    additionalTaxes: false,
    incomeType: 'forbidden',
    withholding: { lines: 'required', itbis: 'optional', isr: 'optional' },
  },
  /** Gastos Menores: small expenses paid by staff. No buyer, nothing taxed. */
  '43': {
    ...SALE,
    name: 'Gastos Menores Electrónico',
    additionalTaxes: false,
    adjustments: false,
    incomeType: 'forbidden',
    credit: false,
    pricesIndicator: false,
    lineTaxes: ['exempt'],
    buyer: { presence: 'forbidden', ids: [], idRequired: false, contact: false },
  },
  /**
   * Regímenes Especiales: an ITBIS-exempt sale to an entity under a special tax regime. Its buyer
   * is identified by RNC, or, being a foreign diplomat, by a foreign identifier.
   */
  '44': {
    ...SALE,
    name: 'Regímenes Especiales Electrónico',
    pricesIndicator: false,
    lineTaxes: ['exempt'],
    buyer: { ...TAXPAYER_BUYER, ids: ['rnc', 'foreignId'] },
  },
  /** Gubernamental: a sale to a government entity. */
  '45': { ...SALE, name: 'Gubernamental Electrónico' },
  /**
   * Exportaciones: a sale of goods abroad, taxed at 0%. The buyer is identified only when a
   * commercial free zone sells to a resident (RNC) or a non-resident (foreign identifier).
   */
  '46': {
    ...SALE,
    name: 'Comprobante de Exportaciones Electrónico',
    additionalTaxes: false,
    pricesIndicator: false,
    lineTaxes: ['itbis0'],
    buyer: { ...TAXPAYER_BUYER, ids: ['rnc', 'foreignId'], idRequired: false },
  },
  /**
   * Pagos al Exterior: a payment for services to a non-resident, from which the issuer withholds
   * the income tax in full. The non-resident may be named, with a foreign identifier.
   */
  '47': {
    ...SALE,
    name: 'Comprobante para Pagos al Exterior Electrónico',
    additionalTaxes: false,
    adjustments: false,
    incomeType: 'forbidden',
    pricesIndicator: false,
    lineTaxes: ['exempt'],
    lineKinds: ['service'],
    buyer: { presence: 'optional', ids: ['foreignId'], idRequired: false, contact: false },
    withholding: { lines: 'required', itbis: 'forbidden', isr: 'required' },
  },
};
