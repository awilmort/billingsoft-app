import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { pdfPages } from '../../../test/pdfText';
import { signerFor } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
import type { EcfInvoice, EcfInvoiceLine } from '../ecf/ecfInvoice';
import { generateEcfXml } from '../ecf/ecfXml';
import { QR_LAYOUT, renderPdf } from './pdf';
import { printedDocument } from './printedDocument';

const sign = signerFor(createTestP12());
const MM = 72 / 25.4;

async function pdfOf(lines: EcfInvoiceLine[], changes: Partial<EcfInvoice> = {}) {
  const { xml } = generateEcfXml({
    ...unsignedInvoice('31', lines, changes),
    signedAt: new Date('2026-10-22T14:05:09Z'),
  });
  const printed = printedDocument(await signXml(xml, sign), {
    environment: 'testecf',
    summarized: false,
  });
  return { printed, pdf: await renderPdf(printed) };
}

describe('renderPdf', () => {
  it('states the other currency the document states: per line, per total, and its rate', async () => {
    const { pdf } = await pdfOf(
      [{ name: 'Café', kind: 'good', quantity: '2', unitPrice: '146.25', tax: 'itbis18' }],
      { currency: { code: 'USD', rate: '58.5000' } },
    );

    const [page] = await pdfPages(pdf);

    for (const shown of [
      'USD: precio 2.50 · valor 5.00',
      'Otra moneda: USD. Tasa de cambio: 58.5000 DOP.',
      'DOP USD',
      'Subtotal gravado 292.50 5.00',
      'Total 345.15 5.90',
    ]) {
      expect(page).toContain(shown);
    }
  });

  it('prints everything DGII asks of a one-page document', async () => {
    const { printed, pdf } = await pdfOf(MIXED_RATES);

    const pages = await pdfPages(pdf);

    expect(pages).toHaveLength(1);
    for (const shown of [
      'Factura de Crédito Fiscal Electrónica',
      'e-NCF: E310000000001',
      'Fecha de vencimiento: 31-12-2027',
      'BillingSoft, S.R.L. RNC: 131000001 Av. Winston Churchill 1099, Santo Domingo',
      'Fecha de emisión: 22-10-2026',
      'Razón social: Hotel Ejemplo, S.A. RNC: 101000002',
      '1.00 Suscripción mensual BillingSoft 2,500.00 450.00 2,500.00',
      '1.00 E Capacitación 200.005 200.01',
      'Subtotal gravado 3,800.25 Subtotal exento 200.01 Total ITBIS 670.04 Total 4,670.30',
      `Código de seguridad: ${printed.securityCode}`,
      'Fecha de firma digital: 22-10-2026 10:05:09',
    ]) {
      expect(pages[0]).toContain(shown);
    }
  });

  it('prints the legal tip, discounts and surcharges as lines of the totals, and says when prices include ITBIS', async () => {
    const { pdf } = await pdfOf(
      [
        {
          name: 'Parrillada',
          kind: 'good',
          quantity: '1',
          unitPrice: '590',
          tax: 'itbis18',
          legalTip: true,
        },
      ],
      {
        pricesIncludeTax: true,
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
    );

    const [page] = await pdfPages(pdf);

    // 590 is 500 net; less 10% it is 450; ITBIS 81; the tip is 10% of 450.
    for (const shown of [
      'Precios con ITBIS incluido.',
      '1.00 Parrillada 590.00 90.00 590.00',
      'Descuento: Cortesía 50.00 Subtotal gravado 450.00 Total ITBIS 81.00 Propina legal (10%) 45.00 Total 576.00',
    ]) {
      expect(page).toContain(shown);
    }
  });

  it('prints a line’s own discount and surcharge under its description', async () => {
    const { pdf } = await pdfOf([
      {
        name: 'Parrillada',
        kind: 'good',
        quantity: '2',
        unitPrice: '500',
        tax: 'itbis18',
        discount: { mode: 'percent', value: '10' },
        surcharge: { mode: 'amount', value: '5' },
      },
    ]);

    const [page] = await pdfPages(pdf);

    expect(page).toContain('Parrillada Descuento: -100.00 Recargo: +5.00');
    expect(page).toContain('2.00 Parrillada');
    expect(page).toContain('905.00');
  });

  it('embeds its fonts, so it reads the same anywhere for the 10 years it is kept', async () => {
    const { pdf } = await pdfOf(SINGLE_LINE);

    expect(pdf.toString('latin1')).toContain('/FontFile2');
  });

  it('continues long documents on further pages, each with its QR code', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => ({
      ...SINGLE_LINE[0]!,
      name: `Línea ${i + 1}`,
    }));
    const { printed, pdf } = await pdfOf(lines);

    const pages = await pdfPages(pdf);

    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((page, index) => {
      expect(page).toContain(`Código de seguridad: ${printed.securityCode}`);
      expect(page).toContain(`Página ${index + 1} de ${pages.length}`);
    });
    expect(pages.at(-1)).toContain('Línea 60');
    expect(pages.at(-1)).toContain('Total 177,000.00');
    expect(pages[0]).not.toContain('Total 177,000.00');
  });

  it('places the QR code as DGII requires: at least 22 mm, 2 cm from the edges, 3 mm clear', () => {
    expect(QR_LAYOUT.size).toBeGreaterThanOrEqual(22 * MM);
    expect(QR_LAYOUT.edge).toBeGreaterThanOrEqual(20 * MM);
    expect(QR_LAYOUT.clearance).toBeGreaterThanOrEqual(3 * MM);
  });
});
