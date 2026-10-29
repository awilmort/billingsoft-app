import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { EcfInvoiceError, type EcfInvoice, type EcfInvoiceLine } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';

const SIGNED_AT = new Date('2026-10-22T14:05:09Z');

const invoice = (...args: Parameters<typeof unsignedInvoice>): EcfInvoice => ({
  ...unsignedInvoice(...args),
  signedAt: SIGNED_AT,
});

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml');
const textOf = (xml: string, tag: string) => parse(xml).getElementsByTagName(tag)[0]?.textContent;

/** The field errors generation refused `input` with. */
function refusal(input: EcfInvoice) {
  try {
    generateEcfXml(input);
  } catch (err) {
    if (err instanceof EcfInvoiceError) return err.issues;
    throw err;
  }
  return [];
}

describe('generateEcfXml against DGII’s official XSD', () => {
  it.each([
    ['31', 'a single line', SINGLE_LINE],
    ['31', 'several lines at every rate', MIXED_RATES],
    ['32', 'a single line', SINGLE_LINE],
    ['32', 'several lines at every rate', MIXED_RATES],
  ] as const)('validates a type %s invoice with %s', async (type, _case, lines) => {
    const { xml } = generateEcfXml(invoice(type, lines));

    expect(await dgiiXsdErrors(type, xml)).toEqual([]);
  });

  it('writes the amounts and their totals', () => {
    const { xml } = generateEcfXml(invoice('31', MIXED_RATES));

    const totals = parse(xml).getElementsByTagName('Totales')[0]!;
    expect(
      Array.from(totals.childNodes).map((node) => `${node.nodeName}=${node.textContent}`),
    ).toEqual([
      'MontoGravadoTotal=3800.25',
      'MontoGravadoI1=3500.00',
      'MontoGravadoI2=250.25',
      'MontoGravadoI3=50.00',
      'MontoExento=200.01',
      'ITBIS1=18',
      'ITBIS2=16',
      'ITBIS3=0',
      'TotalITBIS=670.04',
      'TotalITBIS1=630.00',
      'TotalITBIS2=40.04',
      'TotalITBIS3=0.00',
      'MontoTotal=4670.30',
    ]);
    expect(
      Array.from(parse(xml).getElementsByTagName('Item')).map((item) =>
        ['CantidadItem', 'PrecioUnitarioItem', 'MontoItem'].map(
          (tag) => item.getElementsByTagName(tag)[0]!.textContent,
        ),
      ),
    ).toEqual([
      ['1.00', '2500.00', '2500.00'],
      ['3.00', '333.3333', '1000.00'],
      ['2.50', '100.10', '250.25'],
      ['1.00', '50.00', '50.00'],
      ['1.00', '200.005', '200.01'],
    ]);
  });
});

describe('generateEcfXml', () => {
  it('names the file RNC of the issuer + e-NCF', () => {
    expect(generateEcfXml(invoice('31', SINGLE_LINE)).fileName).toBe('131000001E310000000001.xml');
  });

  it('leaves out every optional field it has no value for: no empty tags', () => {
    const { xml } = generateEcfXml(invoice('32', SINGLE_LINE));

    expect(xml).not.toMatch(/<(\w+)><\/\1>|<\w+\/>/);
    for (const tag of [
      'NombreComercial',
      'CorreoComprador',
      'DescripcionItem',
      'FechaLimitePago',
      'MontoExento',
      'FechaVencimientoSecuencia',
    ]) {
      expect(xml).not.toContain(`<${tag}>`);
    }
  });

  it('escapes content per DGII’s table, and stays valid', async () => {
    const buyer = { rnc: '101000002', razonSocial: `Martínez & Hijos "El Sol" <Tienda> l'Été ©®€` };
    const { xml } = generateEcfXml(invoice('31', SINGLE_LINE, { buyer }));

    expect(xml).toContain(
      '<RazonSocialComprador>Martínez &amp; Hijos &quot;El Sol&quot; &lt;Tienda&gt; l&apos;Été &#169;&#174;&#8364;</RazonSocialComprador>',
    );
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it('dates the signature in Dominican time, and the rest as dd-MM-yyyy', () => {
    const { xml } = generateEcfXml(
      invoice('31', SINGLE_LINE, { payment: { type: 'credit', dueOn: '2026-11-21' } }),
    );

    expect(textOf(xml, 'FechaHoraFirma')).toBe('22-10-2026 10:05:09');
    expect(textOf(xml, 'FechaEmision')).toBe('22-10-2026');
    expect(textOf(xml, 'FechaVencimientoSecuencia')).toBe('31-12-2027');
    expect([textOf(xml, 'TipoPago'), textOf(xml, 'FechaLimitePago')]).toEqual(['2', '21-11-2026']);
  });

  it('lets a type 32 below DOP 250,000 leave out the buyer’s RNC', async () => {
    const { xml } = generateEcfXml(
      invoice('32', SINGLE_LINE, { buyer: { razonSocial: 'Ana Pérez' } }),
    );

    expect(xml).not.toContain('RNCComprador');
    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
  });

  it('writes an anonymous type 32 with an empty buyer section, which the schema requires', async () => {
    const { xml } = generateEcfXml(invoice('32', SINGLE_LINE, { buyer: undefined }));

    expect(xml).toContain('<Comprador></Comprador>');
    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
  });

  it('leaves out the buyer section of a note with no buyer, which the schema allows', () => {
    const { xml } = generateEcfXml(invoice('33', SINGLE_LINE, { buyer: undefined }));

    expect(xml).not.toContain('Comprador');
  });

  it('refuses an anonymous type 32 from DOP 250,000', () => {
    const lines = [{ ...SINGLE_LINE[0]!, unitPrice: '211864.41' }];

    expect(refusal(invoice('32', lines, { buyer: undefined })).map((i) => i.path)).toEqual([
      'buyer.rnc',
    ]);
  });

  it.each([
    [
      'a type 31 without the buyer’s RNC',
      invoice('31', SINGLE_LINE, { buyer: { razonSocial: 'X' } }),
      'buyer.rnc',
    ],
    [
      'a type 32 from DOP 250,000 without the buyer’s RNC',
      invoice('32', [{ ...SINGLE_LINE[0]!, unitPrice: '211864.41' }], {
        buyer: { razonSocial: 'X' },
      }),
      'buyer.rnc',
    ],
    [
      'a type 31 without its range expiry',
      invoice('31', SINGLE_LINE, { sequenceExpiresOn: undefined }),
      'sequenceExpiresOn',
    ],
    [
      'an issuer without its address',
      invoice('32', SINGLE_LINE, {
        issuer: { rnc: '131000001', razonSocial: 'BillingSoft' } as EcfInvoice['issuer'],
      }),
      'issuer.address',
    ],
    ['an e-NCF of another type', invoice('31', SINGLE_LINE, { encf: 'E320000000001' }), 'encf'],
    [
      'a credit due before the issue date',
      invoice('31', SINGLE_LINE, { payment: { type: 'credit', dueOn: '2026-10-21' } }),
      'payment.dueOn',
    ],
    [
      'a zero quantity',
      invoice('31', [{ ...SINGLE_LINE[0]!, quantity: '0.00' }]),
      'lines.0.quantity',
    ],
    [
      'a price with five decimals',
      invoice('31', [{ ...SINGLE_LINE[0]!, unitPrice: '1.23456' }]),
      'lines.0.unitPrice',
    ],
    [
      'a name over 80 characters',
      invoice('31', [{ ...SINGLE_LINE[0]!, name: 'x'.repeat(81) }]),
      'lines.0.name',
    ],
    ['no lines', invoice('31', []), 'lines'],
  ])('refuses %s', (_case, input, path) => {
    expect(refusal(input).map((issue) => issue.path)).toContain(path);
  });
});

/** `section`'s children, as `Tag=text`. */
const childrenOf = (xml: string, section: string, index = 0) =>
  Array.from(parse(xml).getElementsByTagName(section)[index]!.childNodes).map(
    (node) => `${node.nodeName}=${node.textContent}`,
  );

describe('generateEcfXml for notes', () => {
  it('writes what a note modifies, and why', () => {
    const { xml } = generateEcfXml(invoice('34'));

    expect(childrenOf(xml, 'InformacionReferencia')).toEqual([
      'NCFModificado=E310000000001',
      'FechaNCFModificado=01-10-2026',
      'CodigoModificacion=1',
      'RazonModificacion=Factura emitida por error',
    ]);
    expect(xml).not.toContain('FechaVencimientoSecuencia');
  });

  it.each([
    ['2026-09-22', 'exactly 30 days', '0'],
    ['2026-09-21', '31 days', '1'],
  ])(
    'says whether a credit note credits a document over 30 days old (%s: %s before)',
    async (issuedOn, _case, indicator) => {
      const { xml } = generateEcfXml(
        invoice('34', SINGLE_LINE, {
          reference: { ncf: 'E310000000001', issuedOn, modification: 'correctsAmounts' },
        }),
      );

      expect(textOf(xml, 'IndicadorNotaCredito')).toBe(indicator);
      expect(await dgiiXsdErrors('34', xml)).toEqual([]);
    },
  );

  it('says nothing about it on a debit note', () => {
    expect(generateEcfXml(invoice('33')).xml).not.toContain('IndicadorNotaCredito');
  });
});

describe('generateEcfXml with withholding', () => {
  it('writes what each line withholds, and its totals', () => {
    const { xml } = generateEcfXml(invoice('41'));

    expect(childrenOf(xml, 'Retencion')).toEqual([
      'IndicadorAgenteRetencionoPercepcion=1',
      'MontoITBISRetenido=900.00',
      'MontoISRRetenido=500.00',
    ]);
    expect(childrenOf(xml, 'Totales').slice(-3)).toEqual([
      'MontoTotal=5900.00',
      'TotalITBISRetenido=900.00',
      'TotalISRRetencion=500.00',
    ]);
  });

  it('states ITBIS withheld as 0 on an exempt line, as DGII requires', async () => {
    const lines: EcfInvoiceLine[] = [
      { ...SINGLE_LINE[0]!, withholding: { itbis: '450' } },
      { ...SINGLE_LINE[0]!, tax: 'exempt', withholding: { isr: '250' } },
    ];
    const { xml } = generateEcfXml(invoice('31', lines));

    expect(childrenOf(xml, 'Retencion', 1)).toEqual([
      'IndicadorAgenteRetencionoPercepcion=1',
      'MontoITBISRetenido=0.00',
      'MontoISRRetenido=250.00',
    ]);
    expect(textOf(xml, 'TotalITBISRetenido')).toBe('450.00');
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it('writes only the income tax a payment abroad withholds, and the foreign payee', () => {
    const { xml } = generateEcfXml(invoice('47'));

    expect(childrenOf(xml, 'Retencion')).toEqual([
      'IndicadorAgenteRetencionoPercepcion=1',
      'MontoISRRetenido=2700.00',
    ]);
    expect(xml).not.toContain('ITBISRetenido');
    expect(childrenOf(xml, 'Comprador')).toEqual([
      'IdentificadorExtranjero=US-123456789',
      'RazonSocialComprador=Example Software Inc.',
    ]);
  });
});

describe('generateEcfXml across types', () => {
  it('says prices exclude ITBIS only on types that can say so', () => {
    expect(textOf(generateEcfXml(invoice('31')).xml, 'IndicadorMontoGravado')).toBe('0');
    // A type 46 is taxed at 0%, but DGII does not admit the indicator on it.
    const exports = generateEcfXml(invoice('46')).xml;
    expect(exports).not.toContain('IndicadorMontoGravado');
    expect(textOf(exports, 'MontoGravadoI3')).toBe('25000.00');
  });

  it('leaves out the buyer of a minor expense', () => {
    expect(generateEcfXml(invoice('43')).xml).not.toContain('Comprador');
  });

  it('lets a type 32 from DOP 250,000 identify a foreign buyer instead', async () => {
    const { xml } = generateEcfXml(
      invoice('32', [{ ...SINGLE_LINE[0]!, unitPrice: '211864.41' }], {
        buyer: { foreignId: 'PA-998877', razonSocial: 'John Doe' },
      }),
    );

    expect(textOf(xml, 'IdentificadorExtranjero')).toBe('PA-998877');
    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
  });
});
