import { ECF_TYPE_RULES, ECF_TYPES, type EcfType } from '@billingsoft/shared';
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import { MIXED_RATES, unsignedInvoice } from '../../../test/ecfInvoices';
import type { EcfInvoiceLine } from '../ecf/ecfInvoice';
import { generateEcfXml } from '../ecf/ecfXml';
import type { EcfInvoice } from '../ecf/ecfInvoice';
import { issuedAmounts, issuedContent, issuedTotals } from './issuedContent';

const SIGNED_AT = new Date('2026-10-22T14:05:09Z');

/** A decimal string as a number to compare, never as text ("1" and "1.00" are equal). */
const decimal = (value: string | undefined) => (value === undefined ? undefined : new Big(value));

/** What a line says, in comparable terms. */
const comparable = (
  line: Pick<EcfInvoiceLine, 'name' | 'kind' | 'quantity' | 'unitPrice' | 'tax' | 'withholding'>,
) => ({
  name: line.name,
  kind: line.kind,
  tax: line.tax,
  quantity: decimal(line.quantity)!.toFixed(4),
  unitPrice: decimal(line.unitPrice)!.toFixed(4),
  itbisWithheld: decimal(line.withholding?.itbis)?.toFixed(2),
  isrWithheld: decimal(line.withholding?.isr)?.toFixed(2),
});

const xmlOf = (type: EcfType, lines?: EcfInvoiceLine[]) =>
  generateEcfXml({ ...unsignedInvoice(type, lines), signedAt: SIGNED_AT }).xml;

describe('issuedContent', () => {
  it.each(ECF_TYPES)('reads back the income type and lines a type %s was issued with', (type) => {
    const invoice = unsignedInvoice(type);

    const content = issuedContent(xmlOf(type));

    expect(content.incomeType).toBe(invoice.incomeType);
    expect(content.lines.map(comparable)).toEqual(
      invoice.lines.map((line) =>
        comparable({
          ...line,
          // An exempt line that withholds states its ITBIS withheld as 0 (ecfXml.ts).
          withholding: line.withholding && {
            ...line.withholding,
            itbis:
              line.withholding.itbis ??
              (line.tax === 'exempt' && ECF_TYPE_RULES[type].withholding.itbis !== 'forbidden'
                ? '0'
                : undefined),
          },
        }),
      ),
    );
  });

  it('reads every rate, kind and four-decimal price of a mixed invoice, in order', () => {
    const content = issuedContent(xmlOf('31', MIXED_RATES));

    expect(content.lines).toEqual([
      expect.objectContaining({ tax: 'itbis18', kind: 'service', unitPrice: '2500.00' }),
      expect.objectContaining({ tax: 'itbis18', quantity: '3.00', unitPrice: '333.3333' }),
      expect.objectContaining({ tax: 'itbis16', kind: 'good', quantity: '2.50' }),
      expect.objectContaining({ tax: 'itbis0', name: 'Material educativo' }),
      expect.objectContaining({ tax: 'exempt', unitPrice: '200.005' }),
    ]);
    expect(content.lines.every((line) => line.withholding === undefined)).toBe(true);
  });

  it('reads text as written, unescaped', () => {
    const [line] = issuedContent(
      xmlOf('31', [{ ...MIXED_RATES[0]!, name: 'Café & "té" <especial>' }]),
    ).lines;

    expect(line!.name).toBe('Café & "té" <especial>');
  });

  it('refuses a document without lines', () => {
    expect(() => issuedContent('<ECF><Encabezado/></ECF>')).toThrow(/DetallesItems/);
  });
});

describe('issuedContent: what the charges say', () => {
  const xmlWith = (overrides: Partial<EcfInvoice>, lines: EcfInvoiceLine[]) =>
    generateEcfXml({ ...unsignedInvoice('31', lines, overrides), signedAt: SIGNED_AT }).xml;
  const food = (changes: Partial<EcfInvoiceLine> = {}): EcfInvoiceLine => ({
    name: 'Parrillada',
    kind: 'good',
    quantity: '2',
    unitPrice: '500',
    tax: 'itbis18',
    ...changes,
  });

  it('reads which lines carry the legal tip', () => {
    const { lines } = issuedContent(
      xmlWith({}, [food({ legalTip: true }), food({ name: 'Agua', legalTip: false })]),
    );

    expect(lines.map((line) => line.legalTip)).toEqual([true, undefined]);
  });

  it('reads a line’s discount and surcharge as they were stated, where a note starts', () => {
    const { lines } = issuedContent(
      xmlWith({}, [
        food({
          discount: { mode: 'percent', value: '10' },
          surcharge: { mode: 'amount', value: '25' },
        }),
        food({ name: 'Agua' }),
      ]),
    );

    // The percentage as written (two decimals), the amount as DescuentoMonto states it.
    expect(lines.map((line) => [line.discount, line.surcharge])).toEqual([
      [
        { mode: 'percent', value: '10.00' },
        { mode: 'amount', value: '25.00' },
      ],
      [undefined, undefined],
    ]);
  });

  it('gives a line’s fixed discount back in the prices’ terms, with ITBIS when they have it', () => {
    const { lines } = issuedContent(
      xmlWith({ pricesIncludeTax: true }, [
        food({ unitPrice: '590', discount: { mode: 'amount', value: '118' } }),
      ]),
    );

    expect(lines[0]!.discount).toEqual({ mode: 'amount', value: '118.00' });
  });

  it('reads whether the prices include ITBIS', () => {
    expect(issuedContent(xmlWith({ pricesIncludeTax: true }, [food()])).pricesIncludeTax).toBe(
      true,
    );
    expect(issuedContent(xmlWith({}, [food()])).pricesIncludeTax).toBe(false);
  });

  it('reads the discounts and surcharges, with their amounts', () => {
    const { adjustments } = issuedContent(
      xmlWith(
        {
          adjustments: [
            {
              kind: 'discount',
              description: 'Cortesía',
              tax: 'itbis18',
              mode: 'percent',
              value: '10',
            },
            {
              kind: 'surcharge',
              description: 'Empaque',
              tax: 'itbis18',
              mode: 'amount',
              value: '25',
            },
          ],
        },
        [food()],
      ),
    );

    expect(adjustments).toEqual([
      {
        kind: 'discount',
        description: 'Cortesía',
        tax: 'itbis18',
        mode: 'percent',
        value: '10.00',
        amount: '100.00',
      },
      {
        kind: 'surcharge',
        description: 'Empaque',
        tax: 'itbis18',
        mode: 'amount',
        value: '25.00',
        amount: '25.00',
      },
    ]);
  });

  it('gives a fixed amount back as it was stated, with ITBIS when the prices have it', () => {
    // Stated as 118 with prices that include ITBIS, written as 100.00 net.
    const { adjustments } = issuedContent(
      xmlWith(
        {
          pricesIncludeTax: true,
          adjustments: [
            {
              kind: 'discount',
              description: 'Cortesía',
              tax: 'itbis18',
              mode: 'amount',
              value: '118',
            },
          ],
        },
        [food({ unitPrice: '590' })],
      ),
    );

    expect(adjustments).toEqual([expect.objectContaining({ value: '118.00', amount: '100.00' })]);
  });

  it('has no adjustments when there are none', () => {
    expect(issuedContent(xmlWith({}, [food()])).adjustments).toEqual([]);
  });
});

describe('issuedTotals', () => {
  it('reads the totals of a document, the legal tip apart', () => {
    const xml = generateEcfXml({
      ...unsignedInvoice('31', [
        {
          name: 'Parrillada',
          kind: 'good',
          quantity: '2',
          unitPrice: '500',
          tax: 'itbis18',
          legalTip: true,
        },
        { name: 'Capacitación', kind: 'service', quantity: '1', unitPrice: '200', tax: 'exempt' },
      ]),
      signedAt: SIGNED_AT,
    }).xml;

    expect(issuedTotals(xml)).toEqual({
      taxed: '1000.00',
      exempt: '200.00',
      itbis: '180.00',
      legalTip: '100.00',
      total: '1480.00',
    });
  });

  it('leaves out what a document does not have', () => {
    expect(issuedTotals(xmlOf('44'))).toEqual({ exempt: '30000.00', total: '30000.00' });
  });
});

describe('issuedAmounts', () => {
  const xml = generateEcfXml({
    ...unsignedInvoice(
      '31',
      [
        {
          name: 'Parrillada',
          kind: 'good',
          quantity: '2',
          unitPrice: '500',
          tax: 'itbis18',
          discount: { mode: 'percent', value: '10' },
          surcharge: { mode: 'amount', value: '5' },
        },
        { name: 'Agua', kind: 'good', quantity: '1', unitPrice: '50', tax: 'itbis18' },
      ],
      {
        adjustments: [
          {
            kind: 'discount',
            description: 'Cortesía',
            tax: 'itbis18',
            mode: 'percent',
            value: '10',
          },
        ],
      },
    ),
    signedAt: SIGNED_AT,
  }).xml;

  it('reads what each line comes to with its discount and surcharge, and each adjustment', () => {
    expect(issuedAmounts(xml)).toEqual({
      lines: [
        { amount: '905.00', discount: '100.00', surcharge: '5.00' },
        { amount: '50.00', discount: undefined, surcharge: undefined },
      ],
      adjustments: [{ kind: 'discount', description: 'Cortesía', tax: 'itbis18', amount: '95.50' }],
    });
  });
});
