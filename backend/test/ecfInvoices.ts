import { ECF_TYPE_RULES, type EcfType } from '@billingsoft/shared';
import type { EcfInvoiceLine } from '../src/modules/ecf/ecfInvoice';
import type { DocumentDraft } from '../src/modules/documents/issuing.service';
import type { UnsignedEcfInvoice } from '../src/modules/ecf/ecfSigning';

/** Sample documents from BillingSoft, one of each type, for e-CF generation and signing. */

export const SINGLE_LINE: EcfInvoiceLine[] = [
  {
    name: 'Suscripción mensual BillingSoft',
    kind: 'service',
    quantity: '1',
    unitPrice: '2500',
    tax: 'itbis18',
  },
];

export const MIXED_RATES: EcfInvoiceLine[] = [
  ...SINGLE_LINE,
  {
    name: 'Usuarios adicionales',
    description: 'Tres usuarios por encima del plan',
    kind: 'service',
    quantity: '3',
    unitPrice: '333.3333',
    tax: 'itbis18',
  },
  { name: 'Lector de códigos', kind: 'good', quantity: '2.5', unitPrice: '100.10', tax: 'itbis16' },
  { name: 'Material educativo', kind: 'good', quantity: '1', unitPrice: '50', tax: 'itbis0' },
  { name: 'Capacitación', kind: 'service', quantity: '1', unitPrice: '200.0050', tax: 'exempt' },
];

/** The document the samples of notes modify: a type 31 issued earlier the same month. */
export const REFERENCED = { ncf: 'E310000000001', issuedOn: '2026-10-01' } as const;

const TAXPAYER_BUYER = { rnc: '101000002', razonSocial: 'Hotel Ejemplo, S.A.' };

const COMMON = {
  issuedOn: '2026-10-22',
  payment: { type: 'cash' },
  issuer: {
    rnc: '131000001',
    razonSocial: 'BillingSoft, S.R.L.',
    address: 'Av. Winston Churchill 1099, Santo Domingo',
  },
} as const satisfies Partial<DocumentDraft>;

/** A sale of each type, as its type requires it, before issuing gives it an e-NCF. */
export const SAMPLE_DRAFTS: Record<EcfType, DocumentDraft> = {
  '31': { ...COMMON, type: '31', incomeType: '01', buyer: TAXPAYER_BUYER, lines: SINGLE_LINE },
  '32': { ...COMMON, type: '32', incomeType: '01', buyer: TAXPAYER_BUYER, lines: SINGLE_LINE },
  '33': {
    ...COMMON,
    type: '33',
    incomeType: '01',
    buyer: TAXPAYER_BUYER,
    lines: [
      {
        name: 'Intereses por mora',
        kind: 'service',
        quantity: '1',
        unitPrice: '150',
        tax: 'exempt',
      },
    ],
    reference: { ...REFERENCED, modification: 'correctsAmounts', reason: 'Pago tardío' },
  },
  '34': {
    ...COMMON,
    type: '34',
    incomeType: '01',
    buyer: TAXPAYER_BUYER,
    lines: SINGLE_LINE,
    reference: { ...REFERENCED, modification: 'void', reason: 'Factura emitida por error' },
  },
  '41': {
    ...COMMON,
    type: '41',
    buyer: { rnc: '00100000001', razonSocial: 'Juan Pérez' },
    lines: [
      {
        name: 'Servicio de jardinería',
        kind: 'service',
        quantity: '1',
        unitPrice: '5000',
        tax: 'itbis18',
        withholding: { itbis: '900', isr: '500' },
      },
    ],
  },
  '43': {
    ...COMMON,
    type: '43',
    lines: [{ name: 'Peaje', kind: 'service', quantity: '2', unitPrice: '100', tax: 'exempt' }],
  },
  '44': {
    ...COMMON,
    type: '44',
    incomeType: '01',
    buyer: { rnc: '101000003', razonSocial: 'Zona Franca Ejemplo, S.A.' },
    lines: [
      {
        name: 'Suscripción anual',
        kind: 'service',
        quantity: '1',
        unitPrice: '30000',
        tax: 'exempt',
      },
    ],
  },
  '45': {
    ...COMMON,
    type: '45',
    incomeType: '01',
    buyer: { rnc: '401000004', razonSocial: 'Ministerio de Ejemplo' },
    lines: SINGLE_LINE,
  },
  '46': {
    ...COMMON,
    type: '46',
    incomeType: '01',
    buyer: { razonSocial: 'Example Imports LLC' },
    lines: [
      { name: 'Cacao en grano', kind: 'good', quantity: '100', unitPrice: '250', tax: 'itbis0' },
    ],
  },
  '47': {
    ...COMMON,
    type: '47',
    buyer: { foreignId: 'US-123456789', razonSocial: 'Example Software Inc.' },
    lines: [
      {
        name: 'Licencia de software',
        kind: 'service',
        quantity: '1',
        unitPrice: '10000',
        tax: 'exempt',
        withholding: { isr: '2700' },
      },
    ],
  },
};

/** The sample of `type`, with `lines` when given. */
export function sampleDraft(type: EcfType, lines?: EcfInvoiceLine[]): DocumentDraft {
  return { ...SAMPLE_DRAFTS[type], ...(lines && { lines }) };
}

/** The same sample numbered `E…0000000001`; `overrides` replaces whole top-level fields. */
export function unsignedInvoice(
  type: EcfType,
  lines?: EcfInvoiceLine[],
  overrides: Partial<UnsignedEcfInvoice> = {},
): UnsignedEcfInvoice {
  return {
    ...sampleDraft(type, lines),
    encf: `E${type}0000000001`,
    ...(ECF_TYPE_RULES[type].sequenceExpires && { sequenceExpiresOn: '2027-12-31' }),
    ...overrides,
  };
}
