import { ECF_TYPE_RULES, ECF_TYPES, type EcfType, type Presence } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { unsignedInvoice } from '../../../test/ecfInvoices';
import { EcfInvoiceError, type EcfInvoice, type EcfInvoiceLine } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';

const SIGNED_AT = new Date('2026-10-22T14:05:09Z');

const admits = (presence: Presence) => presence !== 'forbidden';
const requires = (presence: Presence) => presence === 'required';

/** An NCF a document of `type` may reference for its first admitted reason. */
function referencedNcf(type: EcfType): string {
  const [modification] = ECF_TYPE_RULES[type].reference.modifications;
  if (modification === 'replacesContingency') {
    return `B${String(Number(type) - 30).padStart(2, '0')}00000001`;
  }
  return modification === 'consumerInvoice' ? 'E320000000001' : 'E310000000001';
}

/**
 * A document of `type` built from its rules alone: with every field they admit (`full`), or with
 * only what they require. Nothing in it is specific to a type.
 */
function fromRules(type: EcfType, full: boolean): EcfInvoice {
  const rules = ECF_TYPE_RULES[type];
  const include = (presence: Presence) => (full ? admits(presence) : requires(presence));
  const { withholding, buyer, reference } = rules;

  const pricesIncludeTax = full && rules.pricesIndicator;
  const line = (tax: EcfInvoiceLine['tax'], kind: EcfInvoiceLine['kind']): EcfInvoiceLine => ({
    name: `Ítem ${tax} ${kind}`,
    // DGII's formula for the tip divides by ITBIS tasa 1 when prices include ITBIS.
    ...(full &&
      rules.additionalTaxes &&
      (!pricesIncludeTax || tax === 'itbis18') && { legalTip: true }),
    ...(full && { description: 'Descripción adicional' }),
    kind,
    quantity: '2',
    unitPrice: '100.5',
    tax,
    ...(include(withholding.lines) && {
      withholding: {
        ...(include(withholding.itbis) && { itbis: tax === 'exempt' ? '0' : '9.05' }),
        ...(include(withholding.isr) && { isr: '20.10' }),
      },
    }),
  });
  const lines = full
    ? rules.lineTaxes.flatMap((tax) => rules.lineKinds.map((kind) => line(tax, kind)))
    : [line(rules.lineTaxes[0]!, rules.lineKinds[0]!)];

  const [id] = buyer.ids;
  const identify = full ? id !== undefined : buyer.idRequired;
  return {
    ...unsignedInvoice(type),
    signedAt: SIGNED_AT,
    ...(pricesIncludeTax && { pricesIncludeTax }),
    incomeType: include(rules.incomeType) ? '01' : undefined,
    payment:
      full && rules.credit ? { type: 'credit', dueOn: '2026-11-21' } : { type: 'cash' as const },
    issuer: {
      rnc: '131000001',
      razonSocial: 'BillingSoft, S.R.L.',
      address: 'Av. Winston Churchill 1099, Santo Domingo',
      ...(full && { tradeName: 'BillingSoft', email: 'facturas@billingsoft.net' }),
    },
    buyer: include(buyer.presence)
      ? {
          ...(identify && (id === 'rnc' ? { rnc: '101000002' } : { foreignId: 'X-123' })),
          ...((full || requires(buyer.presence)) && { razonSocial: 'Comprador, S.A.' }),
          ...(full &&
            buyer.contact && { email: 'compras@comprador.com', address: 'Calle 1, Santiago' }),
        }
      : undefined,
    lines,
    reference: include(reference.presence)
      ? {
          ncf: referencedNcf(type),
          issuedOn: '2026-10-01',
          modification: reference.modifications[0]!,
          ...(full && reference.reason && { reason: 'Corrección' }),
          ...(full && { otherTaxpayerRnc: '101000005' }),
        }
      : undefined,
  };
}

describe('ECF_TYPE_RULES against DGII’s official XSDs', () => {
  it.each(ECF_TYPES)(
    'a type %s with every field its rules admit validates against its schema',
    async (type) => {
      const { xml } = generateEcfXml(fromRules(type, true));

      expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    },
  );

  it.each(ECF_TYPES)(
    'a type %s with only what its rules require validates against its schema',
    async (type) => {
      const { xml } = generateEcfXml(fromRules(type, false));

      expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    },
  );
});

describe('discounts and surcharges against DGII’s official XSDs', () => {
  const withAdjustments = (type: EcfType): EcfInvoice => {
    const base = fromRules(type, true);
    // One adjustment per tax category and kind, without the tip (which they cannot share lines with).
    const lines = base.lines.map(({ legalTip: _tip, ...line }) => line);
    return {
      ...base,
      lines,
      adjustments: [...new Set(lines.map((line) => line.tax))].flatMap((tax) =>
        (['discount', 'surcharge'] as const).map((kind) => ({
          kind,
          description: `${kind} ${tax}`,
          tax,
          mode: 'percent' as const,
          value: '5',
        })),
      ),
    };
  };

  it.each(ECF_TYPES.filter((type) => ECF_TYPE_RULES[type].adjustments))(
    'a type %s with a discount and a surcharge on each tax category validates against its schema',
    async (type) => {
      const { xml } = generateEcfXml(withAdjustments(type));

      expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    },
  );

  it.each(ECF_TYPES.filter((type) => !ECF_TYPE_RULES[type].adjustments))(
    'a type %s refuses them',
    (type) => {
      expect(refusedPaths(withAdjustments(type))).toContain('adjustments');
    },
  );
});

/** The paths of the fields generation refuses `input` for. */
function refusedPaths(input: EcfInvoice): string[] {
  try {
    generateEcfXml(input);
  } catch (err) {
    if (err instanceof EcfInvoiceError) return err.issues.map((issue) => issue.path);
    throw err;
  }
  return [];
}

const invoice = (type: EcfType, overrides: Partial<EcfInvoice> = {}): EcfInvoice => ({
  ...unsignedInvoice(type),
  signedAt: SIGNED_AT,
  ...overrides,
});
const withLine = (type: EcfType, changes: Partial<EcfInvoiceLine>) =>
  invoice(type, { lines: [{ ...invoice(type).lines[0]!, ...changes }] });
const reference = (type: EcfType, changes: Partial<NonNullable<EcfInvoice['reference']>>) =>
  invoice(type, {
    reference: {
      ncf: 'E310000000001',
      issuedOn: '2026-10-01',
      modification: 'void',
      ...changes,
    },
  });

describe('each type’s rules', () => {
  it.each(ECF_TYPES)('let the sample type %s through', (type) => {
    expect(refusedPaths(invoice(type))).toEqual([]);
  });

  it.each([
    [
      'a type 34 with a range expiry',
      invoice('34', { sequenceExpiresOn: '2027-12-31' }),
      'sequenceExpiresOn',
    ],
    [
      'a type 33 without its range expiry',
      invoice('33', { sequenceExpiresOn: undefined }),
      'sequenceExpiresOn',
    ],
    ['a type 33 without its income type', invoice('33', { incomeType: undefined }), 'incomeType'],
    ['a type 41 with an income type', invoice('41', { incomeType: '01' }), 'incomeType'],
    [
      'a type 43 on credit',
      invoice('43', { payment: { type: 'credit', dueOn: '2026-11-01' } }),
      'payment.type',
    ],
    ['a type 44 with a taxed line', withLine('44', { tax: 'itbis18' }), 'lines.0.tax'],
    ['a type 46 with an exempt line', withLine('46', { tax: 'exempt' }), 'lines.0.tax'],
    ['a type 47 selling a good', withLine('47', { kind: 'good' }), 'lines.0.kind'],
    [
      'a type 41 line without withholding',
      withLine('41', { withholding: undefined }),
      'lines.0.withholding',
    ],
    [
      'a type 47 line without income tax withheld',
      withLine('47', { withholding: {} }),
      'lines.0.withholding.isr',
    ],
    [
      'a type 47 withholding ITBIS',
      withLine('47', { withholding: { isr: '1', itbis: '0' } }),
      'lines.0.withholding.itbis',
    ],
    [
      'a type 32 line with withholding',
      withLine('32', { withholding: { isr: '1' } }),
      'lines.0.withholding',
    ],
    [
      'ITBIS withheld on an exempt line',
      withLine('31', { tax: 'exempt', withholding: { itbis: '1' } }),
      'lines.0.withholding.itbis',
    ],
    ['a type 43 with a buyer', invoice('43', { buyer: { razonSocial: 'X' } }), 'buyer'],
    [
      'a type 45 without the buyer’s RNC',
      invoice('45', { buyer: { razonSocial: 'X' } }),
      'buyer.rnc',
    ],
    [
      'a type 44 buyer with no identification',
      invoice('44', { buyer: { razonSocial: 'X' } }),
      'buyer.rnc',
    ],
    [
      'a type 46 buyer without a name',
      invoice('46', { buyer: { foreignId: 'X-1' } }),
      'buyer.razonSocial',
    ],
    [
      'a type 31 buyer identified as a foreigner',
      invoice('31', { buyer: { foreignId: 'X-1', razonSocial: 'X' } }),
      'buyer.foreignId',
    ],
    [
      'a buyer with both an RNC and a foreign identifier',
      invoice('32', { buyer: { rnc: '101000002', foreignId: 'X-1', razonSocial: 'X' } }),
      'buyer.foreignId',
    ],
    ['a type 47 buyer with an RNC', invoice('47', { buyer: { rnc: '101000002' } }), 'buyer.rnc'],
    [
      'a type 47 buyer with an e-mail',
      invoice('47', { buyer: { foreignId: 'X-1', email: 'a@b.com' } }),
      'buyer.email',
    ],
    ['a type 34 without a reference', invoice('34', { reference: undefined }), 'reference'],
    [
      'a type 33 referencing as a consumer invoice',
      reference('33', { modification: 'consumerInvoice' }),
      'reference.modification',
    ],
    [
      'a type 31 voiding a document',
      reference('31', { modification: 'void' }),
      'reference.modification',
    ],
    [
      'a type 45 giving a reason',
      reference('45', { ncf: 'B1500000001', modification: 'replacesContingency', reason: 'X' }),
      'reference.reason',
    ],
    [
      'a reference issued after the document',
      reference('34', { issuedOn: '2026-10-23' }),
      'reference.issuedOn',
    ],
    [
      'a contingency replacement of an e-CF',
      reference('31', { modification: 'replacesContingency' }),
      'reference.ncf',
    ],
    [
      'a contingency replacement of another type’s paper NCF',
      reference('31', { ncf: 'B0200000001', modification: 'replacesContingency' }),
      'reference.ncf',
    ],
    [
      'a consumer-invoice reference to a type 31',
      reference('31', { modification: 'consumerInvoice' }),
      'reference.ncf',
    ],
    ['a malformed NCF', reference('34', { ncf: 'E31000001' }), 'reference.ncf'],
  ] as const)('refuse %s', (_case, input, path) => {
    expect(refusedPaths(input)).toContain(path);
  });

  it.each([
    [
      'a type 31 replacing its paper B01',
      reference('31', { ncf: 'B0100000001', modification: 'replacesContingency' }),
    ],
    [
      'a type 47 replacing its paper B17',
      reference('47', { ncf: 'B1700000001', modification: 'replacesContingency' }),
    ],
    [
      'a type 31 referencing the consumer invoice it supersedes',
      reference('31', { ncf: 'E320000000007', modification: 'consumerInvoice' }),
    ],
    ['a note on a paper NCF of the A series', reference('34', { ncf: 'A010010010100000001' })],
    [
      'a type 32 buyer identified as a foreigner',
      invoice('32', { buyer: { foreignId: 'X-1', razonSocial: 'X' } }),
    ],
    [
      'a type 44 buyer identified as a foreigner',
      invoice('44', { buyer: { foreignId: 'X-1', razonSocial: 'X' } }),
    ],
    ['a type 34 without a buyer', invoice('34', { buyer: undefined })],
  ] as const)('admit %s', (_case, input) => {
    expect(refusedPaths(input)).toEqual([]);
  });
});
