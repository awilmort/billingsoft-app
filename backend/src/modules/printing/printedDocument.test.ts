import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { signerFor } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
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
