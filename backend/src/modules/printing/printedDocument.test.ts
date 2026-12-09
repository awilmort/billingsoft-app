import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { signerFor } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
import type { EcfInvoice, EcfInvoiceLine } from '../ecf/ecfInvoice';
import { generateEcfXml } from '../ecf/ecfXml';
import { securityCode } from '../ecf/rfce';
import { printedDocument } from './printedDocument';

const sign = signerFor(createTestP12());
const SIGNED_AT = new Date('2026-10-22T14:05:09Z');

/** A signed sample of `type`, as issuing stores it. */
async function signed(...args: Parameters<typeof unsignedInvoice>) {
  const { xml } = generateEcfXml({ ...unsignedInvoice(...args), signedAt: SIGNED_AT });
  return signXml(xml, sign);
}

describe('printedDocument', () => {
  const food = (changes: Partial<EcfInvoiceLine> = {}): EcfInvoiceLine => ({
    name: 'Parrillada',
    kind: 'good',
    quantity: '2',
    unitPrice: '500',
    tax: 'itbis18',
    ...changes,
  });
  const signedWith = async (changes: Partial<EcfInvoice>, lines: EcfInvoiceLine[]) => {
    const { xml } = generateEcfXml({
      ...unsignedInvoice('31', lines, changes),
      signedAt: SIGNED_AT,
    });
    return printedDocument(await signXml(xml, sign), { environment: 'testecf', summarized: false });
  };

  it('shows the legal tip apart from the ITBIS, in the totals', async () => {
    const printed = await signedWith({}, [food({ legalTip: true })]);

    expect(printed.totals).toMatchObject({
      taxed: '1000.00',
      itbis: '180.00',
      legalTip: '100.00',
      total: '1280.00',
    });
  });

  it('shows the discounts and surcharges, with their amounts, and what the lines include', async () => {
    const printed = await signedWith(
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
    );

    expect(printed.adjustments).toEqual([
      { kind: 'discount', description: 'Cortesía', amount: '100.00' },
      { kind: 'surcharge', description: 'Empaque', amount: '25.00' },
    ]);
    expect(printed.totals.taxed).toBe('925.00');
  });

  it('shows what a line’s own discount and surcharge take off and add, and what it comes to', async () => {
    const printed = await signedWith({}, [
      food({
        quantity: '2',
        unitPrice: '500',
        discount: { mode: 'percent', value: '10' },
        surcharge: { mode: 'amount', value: '5' },
      }),
      food({ name: 'Agua', quantity: '1', unitPrice: '50' }),
    ]);

    expect(printed.lines).toEqual([
      expect.objectContaining({
        unitPrice: '500.00',
        discount: '100.00',
        surcharge: '5.00',
        amount: '905.00',
      }),
      expect.objectContaining({ discount: undefined, surcharge: undefined, amount: '50.00' }),
    ]);
    expect(printed.totals.taxed).toBe('955.00');
  });

  it('shows, for prices that include ITBIS, the ITBIS each line includes', async () => {
    const printed = await signedWith({ pricesIncludeTax: true }, [
      food({ quantity: '1', unitPrice: '590' }),
      food({ name: 'Libro', tax: 'exempt', quantity: '1', unitPrice: '100' }),
    ]);

    expect(printed.pricesIncludeTax).toBe(true);
    // Printed as priced, 590.00; 90.00 of it is ITBIS (not 590 × 18%).
    expect(printed.lines).toEqual([
      expect.objectContaining({ unitPrice: '590.00', itbis: '90.00', amount: '590.00' }),
      expect.objectContaining({ exempt: true, itbis: undefined }),
    ]);
  });

  it('reads what a printed credit-fiscal invoice shows from its signed XML', async () => {
    const xml = await signed('31', MIXED_RATES);

    const printed = printedDocument(xml, { environment: 'testecf', summarized: false });

    expect(printed).toEqual({
      typeName: 'Factura de Crédito Fiscal Electrónica',
      encf: 'E310000000001',
      sequenceExpiresOn: '31-12-2027',
      reference: undefined,
      issuer: {
        tradeName: undefined,
        razonSocial: 'BillingSoft, S.R.L.',
        rnc: '131000001',
        address: 'Av. Winston Churchill 1099, Santo Domingo',
      },
      issuedOn: '22-10-2026',
      buyer: { razonSocial: 'Hotel Ejemplo, S.A.', rnc: '101000002', foreignId: undefined },
      lines: [
        expect.objectContaining({
          quantity: '1.00',
          exempt: false,
          itbis: '450.00',
          amount: '2500.00',
        }),
        expect.objectContaining({ unitPrice: '333.3333', itbis: '180.00', amount: '1000.00' }),
        expect.objectContaining({ itbis: '40.04', amount: '250.25' }),
        expect.objectContaining({ itbis: '0.00', amount: '50.00' }),
        expect.objectContaining({ name: 'Capacitación', exempt: true, itbis: undefined }),
      ],
      pricesIncludeTax: false,
      adjustments: [],
      totals: {
        taxed: '3800.25',
        exempt: '200.01',
        itbis: '670.04',
        total: '4670.30',
        itbisWithheld: undefined,
        isrWithheld: undefined,
      },
      securityCode: securityCode(xml),
      signedAt: '22-10-2026 10:05:09',
      timbreUrl: expect.stringMatching(
        /^https:\/\/ecf\.dgii\.gov\.do\/testecf\/ConsultaTimbre\?RncEmisor=131000001&RncComprador=101000002&ENCF=E310000000001&/,
      ) as string,
    });
  });

  it('states what a note modifies, and why, in words', async () => {
    const printed = printedDocument(await signed('34'), {
      environment: 'testecf',
      summarized: false,
    });

    expect(printed).toMatchObject({
      typeName: 'Nota de Crédito Electrónica',
      reference: { ncf: 'E310000000001', modification: 'Anula el NCF modificado' },
      sequenceExpiresOn: undefined,
    });
  });

  it('points a summarized consumer invoice’s QR at the consumer-invoice timbre', async () => {
    const printed = printedDocument(await signed('32'), { environment: 'ecf', summarized: true });

    expect(printed.timbreUrl).toMatch(/^https:\/\/fc\.dgii\.gov\.do\/ecf\/ConsultaTimbreFC\?/);
  });

  it('prints no customer for an anonymous consumer invoice', async () => {
    const printed = printedDocument(await signed('32', SINGLE_LINE, { buyer: undefined }), {
      environment: 'ecf',
      summarized: true,
    });

    expect(printed.buyer).toBeUndefined();
  });

  it('shows withheld taxes and a foreign payee', async () => {
    const printed = printedDocument(await signed('47'), {
      environment: 'testecf',
      summarized: false,
    });

    expect(printed.buyer).toEqual({
      razonSocial: 'Example Software Inc.',
      rnc: undefined,
      foreignId: 'US-123456789',
    });
    expect(printed.totals).toMatchObject({ exempt: '10000.00', isrWithheld: '2700.00' });
  });
});
