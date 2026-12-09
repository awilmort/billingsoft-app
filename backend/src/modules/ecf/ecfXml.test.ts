import { DOMParser, type Element } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { EcfInvoiceError, type EcfInvoice, type EcfInvoiceLine } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';

const SIGNED_AT = new Date('2026-10-22T14:05:09Z');
const SAMPLE_41_LINE = unsignedInvoice('41').lines[0]!;
const SAMPLE_46_LINE = unsignedInvoice('46').lines[0]!;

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

const RESTAURANT: EcfInvoiceLine[] = [
  {
    name: 'Parrillada',
    kind: 'good',
    quantity: '2',
    unitPrice: '500',
    tax: 'itbis18',
    legalTip: true,
  },
  {
    name: 'Cerveza',
    kind: 'good',
    quantity: '4',
    unitPrice: '125',
    tax: 'itbis18',
    legalTip: true,
  },
];
const childNames = (xml: string, tag: string) =>
  Array.from(parse(xml).getElementsByTagName(tag)[0]!.childNodes).map(
    (node) => `${node.nodeName}=${node.textContent}`,
  );

describe('generateEcfXml: the legal tip', () => {
  it.each(['31', '32', '33', '34', '44', '45'] as const)(
    'writes it on a type %s as DGII’s additional tax 001, and the schema accepts it',
    async (type) => {
      const lines = RESTAURANT.map((line) => ({
        ...line,
        tax: type === '44' ? ('exempt' as const) : line.tax,
      }));
      const { xml } = generateEcfXml(invoice(type, lines));

      expect(textOf(xml, 'MontoImpuestoAdicional')).toBe('150.00');
      expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    },
  );

  it('tags each tipped line, states the tax in the totals, and adds it to the total', () => {
    const lines = [...RESTAURANT, { ...RESTAURANT[0]!, name: 'Agua', legalTip: false }];
    const { xml } = generateEcfXml(invoice('31', lines));

    const items = Array.from(parse(xml).getElementsByTagName('Item'));
    expect(items.map((item) => item.getElementsByTagName('TipoImpuesto')[0]?.textContent)).toEqual([
      '001',
      '001',
      undefined,
    ]);
    expect(childNames(xml, 'Totales')).toEqual([
      'MontoGravadoTotal=2500.00',
      'MontoGravadoI1=2500.00',
      'ITBIS1=18',
      'TotalITBIS=450.00',
      'TotalITBIS1=450.00',
      'MontoImpuestoAdicional=150.00',
      'ImpuestosAdicionales=00110150.00',
      'MontoTotal=3100.00',
    ]);
  });

  it('states the rate and amount of the tax inside the totals', () => {
    const { xml } = generateEcfXml(invoice('31', RESTAURANT));

    const tax = parse(xml)
      .getElementsByTagName('ImpuestosAdicionales')[0]!
      .getElementsByTagName('ImpuestoAdicional')[0]!;
    expect(
      Array.from(tax.childNodes).map((node) => `${node.nodeName}=${node.textContent}`),
    ).toEqual(['TipoImpuesto=001', 'TasaImpuestoAdicional=10', 'OtrosImpuestosAdicionales=150.00']);
  });

  it('writes nothing of it when no line carries it', () => {
    const { xml } = generateEcfXml(invoice('31', SINGLE_LINE));

    for (const tag of [
      'TablaImpuestoAdicional',
      'ImpuestosAdicionales',
      'MontoImpuestoAdicional',
    ]) {
      expect(xml).not.toContain(`<${tag}>`);
    }
  });

  it.each([
    ['a type 41', invoice('41', [{ ...SAMPLE_41_LINE, legalTip: true }]), 'lines.0.legalTip'],
    ['a type 46', invoice('46', [{ ...SAMPLE_46_LINE, legalTip: true }]), 'lines.0.legalTip'],
    ['a free document', invoice('31', RESTAURANT, { payment: { type: 'free' } }), 'payment.type'],
    [
      'a line below DOP 0.05, whose tip rounds to nothing',
      invoice('31', [{ ...RESTAURANT[0]!, quantity: '1', unitPrice: '0.04' }]),
      'lines.0.legalTip',
    ],
  ])('refuses the tip on %s', (_case, input, path) => {
    expect(refusal(input).map((issue) => issue.path)).toContain(path);
  });
});

describe('generateEcfXml: prices that include ITBIS', () => {
  it('says so in the header and states the base without the ITBIS', async () => {
    const { xml } = generateEcfXml(
      invoice('32', [{ ...SINGLE_LINE[0]!, unitPrice: '118' }], { pricesIncludeTax: true }),
    );

    expect(textOf(xml, 'IndicadorMontoGravado')).toBe('1');
    expect(textOf(xml, 'MontoGravadoI1')).toBe('100.00');
    expect(textOf(xml, 'TotalITBIS')).toBe('18.00');
    expect(textOf(xml, 'PrecioUnitarioItem')).toBe('118.00');
    expect(textOf(xml, 'MontoItem')).toBe('118.00');
    expect(textOf(xml, 'MontoTotal')).toBe('118.00');
    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
  });

  it('computes the tip on the price without ITBIS', () => {
    const { xml } = generateEcfXml(
      invoice('32', [{ ...SINGLE_LINE[0]!, unitPrice: '118', legalTip: true }], {
        pricesIncludeTax: true,
      }),
    );

    expect(textOf(xml, 'MontoImpuestoAdicional')).toBe('10.00');
    expect(textOf(xml, 'MontoTotal')).toBe('128.00');
  });

  it('writes 0 when prices exclude ITBIS, as before', () => {
    expect(textOf(generateEcfXml(invoice('32', SINGLE_LINE)).xml, 'IndicadorMontoGravado')).toBe(
      '0',
    );
  });

  it.each([
    [
      'a type 44, whose lines are exempt',
      invoice('44', undefined, { pricesIncludeTax: true }),
      'pricesIncludeTax',
    ],
    [
      'a tip on a line taxed at 16%, which DGII’s formula does not cover',
      invoice('32', [{ ...SINGLE_LINE[0]!, tax: 'itbis16', legalTip: true }], {
        pricesIncludeTax: true,
      }),
      'lines.0.legalTip',
    ],
  ])('refuses prices with ITBIS on %s', (_case, input, path) => {
    expect(refusal(input).map((issue) => issue.path)).toContain(path);
  });
});

describe('generateEcfXml: discounts and surcharges', () => {
  const discount = (value: string): NonNullable<EcfInvoice['adjustments']>[number] => ({
    kind: 'discount',
    description: 'Descuento de cortesía',
    tax: 'itbis18',
    mode: 'percent',
    value,
  });

  it('writes them after the lines, in DGII’s fields, and the schema accepts them', async () => {
    const { xml } = generateEcfXml(
      invoice('31', RESTAURANT, {
        adjustments: [
          discount('10'),
          {
            kind: 'surcharge',
            description: 'Cargo por empaque',
            tax: 'itbis18',
            mode: 'amount',
            value: '25',
          },
        ],
      }),
    );

    const [first, second] = Array.from(parse(xml).getElementsByTagName('DescuentoORecargo'));
    const fields = (node: Element | undefined) =>
      Array.from(node!.childNodes).map((child) => `${child.nodeName}=${child.textContent}`);
    expect(fields(first)).toEqual([
      'NumeroLinea=1',
      'TipoAjuste=D',
      'DescripcionDescuentooRecargo=Descuento de cortesía',
      'TipoValor=%',
      'ValorDescuentooRecargo=10.00',
      'MontoDescuentooRecargo=150.00',
      'IndicadorFacturacionDescuentooRecargo=1',
    ]);
    expect(fields(second)).toEqual([
      'NumeroLinea=2',
      'TipoAjuste=R',
      'DescripcionDescuentooRecargo=Cargo por empaque',
      'TipoValor=$',
      'MontoDescuentooRecargo=25.00',
      'IndicadorFacturacionDescuentooRecargo=1',
    ]);
    // 1500 − 150 + 25 = 1375 taxed; the tip is 10% of the same 1375, all its lines being tipped.
    expect(textOf(xml, 'MontoGravadoI1')).toBe('1375.00');
    expect(textOf(xml, 'MontoImpuestoAdicional')).toBe('137.50');
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it.each([
    [
      'a type 43',
      invoice('43', undefined, { adjustments: [{ ...discount('10'), tax: 'exempt' }] }),
      'adjustments',
    ],
    [
      'a category no line has',
      invoice('31', SINGLE_LINE, { adjustments: [{ ...discount('10'), tax: 'itbis16' }] }),
      'adjustments.0.tax',
    ],
    [
      'a discount over 100%',
      invoice('31', SINGLE_LINE, { adjustments: [discount('100.01')] }),
      'adjustments.0.value',
    ],
    [
      'a discount that takes the base below zero',
      invoice('31', SINGLE_LINE, {
        adjustments: [{ ...discount('3000'), mode: 'amount' }],
      }),
      'adjustments.0.value',
    ],
    [
      'a fixed amount on a document with several tax categories (DGII: a percentage then)',
      invoice('31', MIXED_RATES, { adjustments: [{ ...discount('10'), mode: 'amount' }] }),
      'adjustments.0.mode',
    ],
    [
      'a tip and a discount on a document with several tax categories',
      invoice(
        '31',
        [
          { ...RESTAURANT[0]!, tax: 'itbis18' },
          { ...MIXED_RATES[4]!, legalTip: false },
        ],
        {
          adjustments: [discount('10')],
        },
      ),
      'adjustments',
    ],
    [
      'more than twenty',
      invoice('31', SINGLE_LINE, { adjustments: Array.from({ length: 21 }, () => discount('1')) }),
      'adjustments',
    ],
    [
      'a description over 45 characters',
      invoice('31', SINGLE_LINE, {
        adjustments: [{ ...discount('1'), description: 'x'.repeat(46) }],
      }),
      'adjustments.0.description',
    ],
  ])('refuses %s', (_case, input, path) => {
    expect(refusal(input).map((issue) => issue.path)).toContain(path);
  });
});

describe('generateEcfXml: a line’s own discount and surcharge', () => {
  const BEER = (extra: Partial<EcfInvoiceLine>): EcfInvoiceLine => ({
    name: 'Cerveza',
    kind: 'good',
    quantity: '4',
    unitPrice: '125',
    tax: 'itbis18',
    ...extra,
  });
  const itemElements = (xml: string) =>
    Array.from(parse(xml).getElementsByTagName('Item')[0]!.childNodes).map((node) => node.nodeName);
  const discounts = { discount: { mode: 'percent', value: '10' } } as const;

  it('writes the discount and its distribution table before the tax and the amount, as the schema orders', async () => {
    const { xml } = generateEcfXml(
      invoice('31', [
        BEER({
          discount: { mode: 'percent', value: '10' },
          surcharge: { mode: 'amount', value: '5' },
          legalTip: true,
        }),
      ]),
    );

    expect(itemElements(xml)).toEqual([
      'NumeroLinea',
      'IndicadorFacturacion',
      'NombreItem',
      'IndicadorBienoServicio',
      'CantidadItem',
      'PrecioUnitarioItem',
      'DescuentoMonto',
      'TablaSubDescuento',
      'RecargoMonto',
      'TablaSubRecargo',
      'TablaImpuestoAdicional',
      'MontoItem',
    ]);
    expect(textOf(xml, 'DescuentoMonto')).toBe('50.00');
    expect(childNames(xml, 'SubDescuento')).toEqual([
      'TipoSubDescuento=%',
      'SubDescuentoPorcentaje=10.00',
      'MontoSubDescuento=50.00',
    ]);
    expect(textOf(xml, 'RecargoMonto')).toBe('5.00');
    expect(childNames(xml, 'SubRecargo')).toEqual(['TipoSubRecargo=$', 'MontoSubRecargo=5.00']);
    expect(textOf(xml, 'MontoItem')).toBe('455.00');
    // The amount is net of the line's own discount and surcharge, and so are the base and the tip.
    expect(textOf(xml, 'MontoGravadoI1')).toBe('455.00');
    expect(textOf(xml, 'MontoImpuestoAdicional')).toBe('45.50');
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it('writes nothing of them for a line that has none', () => {
    const { xml } = generateEcfXml(invoice('31', [BEER({})]));

    expect(xml).not.toMatch(/Descuento|Recargo|SubDescuento|SubRecargo/);
  });

  it.each(['31', '32', '33', '34', '45'] as const)(
    'is accepted by the schema of a type %s',
    async (type) => {
      const { xml } = generateEcfXml(invoice(type, [BEER({ ...discounts })]));

      expect(textOf(xml, 'DescuentoMonto')).toBe('50.00');
      expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    },
  );

  it.each([
    ['41', { ...SAMPLE_41_LINE, ...discounts }],
    ['46', { ...SAMPLE_46_LINE, ...discounts }],
    ['44', { ...unsignedInvoice('44').lines[0]!, ...discounts }],
  ] as const)('is accepted by the schema of a type %s', async (type, line) => {
    const { xml } = generateEcfXml(invoice(type, [line]));

    expect(textOf(xml, 'DescuentoMonto')).not.toBeUndefined();
    expect(await dgiiXsdErrors(type, xml)).toEqual([]);
  });

  it('is accepted with prices that include ITBIS, the amounts in the prices’ terms', async () => {
    const { xml } = generateEcfXml(
      invoice('31', [BEER({ unitPrice: '118', discount: { mode: 'amount', value: '59' } })], {
        pricesIncludeTax: true,
      }),
    );

    expect(textOf(xml, 'DescuentoMonto')).toBe('59.00');
    expect(textOf(xml, 'MontoItem')).toBe('413.00');
    // 413 / 1.18 = 350 of base, 63 of ITBIS.
    expect(textOf(xml, 'MontoGravadoI1')).toBe('350.00');
    expect(textOf(xml, 'TotalITBIS')).toBe('63.00');
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it('is accepted together with global discounts and surcharges', async () => {
    const { xml } = generateEcfXml(
      invoice('31', [BEER({ ...discounts })], {
        adjustments: [
          {
            kind: 'discount',
            description: 'Cortesía',
            tax: 'itbis18',
            mode: 'percent',
            value: '10',
          },
        ],
      }),
    );

    // 500 − 50 = 450 by the line; the global 10% is of 450.
    expect(textOf(xml, 'MontoDescuentooRecargo')).toBe('45.00');
    expect(textOf(xml, 'MontoGravadoI1')).toBe('405.00');
    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it.each([
    [
      'a type 43',
      invoice('43', [{ ...unsignedInvoice('43').lines[0]!, ...discounts }]),
      'lines.0.discount',
    ],
    [
      'a discount of more than the line, which no surcharge pays for',
      invoice('31', [
        BEER({
          discount: { mode: 'amount', value: '500.01' },
          surcharge: { mode: 'amount', value: '100' },
        }),
      ]),
      'lines.0.discount.value',
    ],
    [
      'a percentage discount over 100%',
      invoice('31', [BEER({ discount: { mode: 'percent', value: '100.01' } })]),
      'lines.0.discount.value',
    ],
    [
      'a percentage surcharge over 999.99%',
      invoice('31', [BEER({ surcharge: { mode: 'percent', value: '1000' } })]),
      'lines.0.surcharge.value',
    ],
    [
      'a discount of nothing',
      invoice('31', [BEER({ discount: { mode: 'amount', value: '0' } })]),
      'lines.0.discount.value',
    ],
    [
      'a discount that takes the tip to nothing',
      invoice('31', [BEER({ discount: { mode: 'percent', value: '100' }, legalTip: true })]),
      'lines.0.legalTip',
    ],
  ])('refuses %s', (_case, input, path) => {
    expect(refusal(input).map((issue) => issue.path)).toContain(path);
  });

  it('lets a discount equal its line', () => {
    expect(refusal(invoice('31', [BEER({ discount: { mode: 'amount', value: '500' } })]))).toEqual(
      [],
    );
  });
});
