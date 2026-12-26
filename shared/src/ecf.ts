import { z } from 'zod';

/**
 * The e-CF vocabulary the API's contracts share with the engine that issues documents
 * (backend/src/modules/ecf, BILLINGSOFT_ARCHITECTURE.md §3.2), so a request the contract accepts
 * speaks the engine's terms.
 */

/** DGII's `TipoIngresos`: 01 operations, 02 financial, 03 extraordinary, 04 leases, 05 sale of depreciable assets, 06 other. */
export const INCOME_TYPES = ['01', '02', '03', '04', '05', '06'] as const;
export type IncomeType = (typeof INCOME_TYPES)[number];

/**
 * How a line is taxed (DGII's `IndicadorFacturacion`): ITBIS at 18%, 16% or 0%, or exempt. A
 * document's prices exclude ITBIS, or include it when it says so (`IndicadorMontoGravado`).
 */
export const LINE_TAXES = ['itbis18', 'itbis16', 'itbis0', 'exempt'] as const;
export type LineTax = (typeof LINE_TAXES)[number];

/**
 * The legal tip (propina legal, Código de Trabajo art. 228): 10% on what is consumed at the
 * establishment, DGII's additional tax `001` (Tabla I of "Formato e-CF"). It is not ITBIS-taxable
 * and not the business's income.
 */
export const LEGAL_TIP_RATE = 10;
export const LEGAL_TIP_CODE = '001';

/**
 * A global discount or surcharge (`DescuentosORecargos`): `discount` lowers and `surcharge` raises
 * the taxable base of the tax category it names; a `percent` of that base, or an `amount`.
 */
export const ADJUSTMENT_KINDS = ['discount', 'surcharge'] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];
export const ADJUSTMENT_MODES = ['percent', 'amount'] as const;
export type AdjustmentMode = (typeof ADJUSTMENT_MODES)[number];
/** DGII admits up to 20 lines in `DescuentosORecargos`, and 45 characters of description. */
export const MAX_ADJUSTMENTS = 20;
export const ADJUSTMENT_DESCRIPTION_MAX = 45;

/**
 * The most a percentage discount or surcharge can be, global or on a line: a discount cannot take
 * more than everything, a surcharge has DGII's three integer digits and two decimals.
 */
export const maxPercent = (kind: AdjustmentKind): number => (kind === 'discount' ? 100 : 999.99);

/**
 * The currencies an e-CF can also state its amounts in (`TipoMoneda`): Tabla II, "Codificación
 * Monedas", of DGII's "Formato e-CF", in its own codes (the yuan is `CHY`, not ISO's `CNY`). The
 * peso is not one of them: every amount of an e-CF is in DOP, and these come beside it.
 */
export const OTHER_CURRENCIES = [
  'BRL',
  'CAD',
  'CHF',
  'CHY',
  'COP',
  'DKK',
  'EUR',
  'GBP',
  'HTG',
  'JPY',
  'MXN',
  'NOK',
  'SCP',
  'SEK',
  'USD',
  'VEF',
  'XDR',
] as const;
export type OtherCurrencyCode = (typeof OTHER_CURRENCIES)[number];

/** `TipoCambio`, the DOP one unit of the other currency is worth: 3 integers and 4 decimals. */
export const EXCHANGE_RATE_PATTERN = /^\d{1,3}(\.\d{1,4})?$/;

/** The other currency of a document, as its caller states it. */
export const currencySchema = z.object({
  code: z.enum(OTHER_CURRENCIES, {
    error: `Elija una moneda de la tabla de la DGII (${OTHER_CURRENCIES.join(', ')}). El peso (DOP) no se indica: omita la moneda.`,
  }),
  rate: z
    .string()
    .trim()
    .regex(EXCHANGE_RATE_PATTERN, 'Ingrese la tasa con hasta 3 enteros y 4 decimales.')
    .refine((value) => /[1-9]/.test(value), 'La tasa debe ser mayor que cero.'),
});
export type Currency = z.infer<typeof currencySchema>;

/** What a request with another currency writes its amounts in: pesos, or that currency. */
export const AMOUNTS_IN = ['DOP', 'currency'] as const;
export type AmountsIn = (typeof AMOUNTS_IN)[number];

/**
 * A document's amounts in its other currency (`OtraMoneda`), each its own DOP amount divided by the
 * rate: what a receipt prints beside the pesos. A total is not the sum of the converted lines.
 */
export const otherCurrencySchema = z.object({
  code: z.string(),
  /** DOP for one unit of the currency. */
  rate: z.string(),
  totals: z.object({
    taxed: z.string().optional(),
    exempt: z.string().optional(),
    itbis: z.string().optional(),
    legalTip: z.string().optional(),
    total: z.string(),
  }),
  /** In the order of the document's lines. */
  lines: z.array(
    z.object({
      unitPrice: z.string(),
      amount: z.string(),
      discount: z.string().optional(),
      surcharge: z.string().optional(),
    }),
  ),
  /** In the order of the document's global discounts and surcharges. */
  adjustments: z.array(z.object({ amount: z.string() })),
});
export type OtherCurrency = z.infer<typeof otherCurrencySchema>;

/** What a line is (DGII's `IndicadorBienoServicio`). */
export const LINE_KINDS = ['good', 'service'] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/** Characters XML 1.0 cannot carry at all (C0 controls other than tab and line breaks). */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
export const XML_INVALID_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/;

/** DGII's own e-mail pattern (`CorreoValidationType`), stricter than RFC 5322. */
export const DGII_EMAIL_PATTERN = /^\w+([-+.]\w+)*@\w+([-.]\w+)*\.\w+([-.]\w+)*$/;

/**
 * A decimal amount as people read it: thousands grouped, at least two decimals (`1234567.5` →
 * `1,234,567.50`). From the decimal string, never through a float.
 */
export function formatAmount(amount: string): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}

/** A text DGII stores (`ALFANUM`): trimmed, 1 to `max` characters, nothing XML cannot carry. */
export const ecfTextSchema = (max: number, required: string) =>
  z
    .string()
    .trim()
    .min(1, required)
    .max(max, `No puede pasar de ${max} caracteres.`)
    .refine((value) => !XML_INVALID_CHARACTERS.test(value), 'Contiene caracteres no permitidos.');

/** An e-mail DGII accepts (`CorreoValidationType`, at most 80 characters). */
export const ecfEmailSchema = z
  .string()
  .trim()
  .max(80, 'El correo no puede pasar de 80 caracteres.')
  .regex(DGII_EMAIL_PATTERN, 'Ingrese un correo válido.');
