import { ECF_TYPE_RULES, ECF_TYPES, type EcfType } from '@billingsoft/shared';
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import { MIXED_RATES, unsignedInvoice } from '../../../test/ecfInvoices';
import type { EcfInvoiceLine } from '../ecf/ecfInvoice';
import { generateEcfXml } from '../ecf/ecfXml';
import { issuedContent } from './issuedContent';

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
