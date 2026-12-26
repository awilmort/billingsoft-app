import { ECF_TYPES, OTHER_CURRENCIES } from '@billingsoft/shared';
import { DOMParser } from '@xmldom/xmldom';
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { signerFor } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
import type { EcfInvoice, EcfInvoiceLine } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';
import {
  inPesos,
  otherCurrencyOf,
  pricedInOtherCurrency,
  unitPriceInOtherCurrency,
} from './otherCurrency';
import { buildRfce } from './rfce';

const USD = { code: 'USD', rate: '58.5000' } as const;

const generate = (...args: Parameters<typeof unsignedInvoice>) => {
  const invoice: EcfInvoice = {
    ...unsignedInvoice(...args),
    signedAt: new Date('2026-10-22T14:05:09Z'),
  };
  return generateEcfXml(invoice).xml;
};
const rootOf = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml').documentElement!;
const read = (xml: string) => otherCurrencyOf(rootOf(xml));
/** The names and texts of the children of the first `section`. */
const children = (xml: string, section: string) =>
  Array.from(rootOf(xml).getElementsByTagName(section)[0]!.childNodes).map(
    (node) => `${node.nodeName}=${node.textContent}`,
  );
const line = (unitPrice: string, extra: Partial<EcfInvoiceLine> = {}): EcfInvoiceLine => ({
  name: 'Producto',
  kind: 'good',
  quantity: '1',
  unitPrice,
  tax: 'itbis18',
  ...extra,
});

describe('unitPriceInOtherCurrency', () => {
  const price = (unitPrice: string, rate: string) =>
    unitPriceInOtherCurrency(unitPrice, rate).toFixed();

  it.each([
    ['a shelf price times the rate, exact', '146.25', '58.5000', '2.5'],
    ['the same, rounded to the centavo', '145.67', '58.5000', '2.49'],
    ['the same, unrounded', '145.665', '58.5000', '2.49'],
    ['the same, with trailing zeros', '145.6700', '58.5000', '2.49'],
  ])('states two decimals for %s', (_case, unitPrice, rate, expected) => {
    expect(price(unitPrice, rate)).toBe(expected);
  });

  it.each([
    ['a peso price no two decimals give back', '1.00', '58.5000', '0.0171'],
    ['DGII’s own example line', '450.00', '57.0000', '7.8947'],
  ])('states four decimals for %s', (_case, unitPrice, rate, expected) => {
    expect(price(unitPrice, rate)).toBe(expected);
  });

  // The point of the rule: what a point of sale prices in another currency comes back as it was.
  it.each(['1.0000', '58.5000', '63.2575', '74.1234', '999.9999'])(
    'gives back every shelf price from 0.01 to 20.00 at %s, from a centavo-rounded DOP price',
    (rate) => {
      const wrong: string[] = [];
      for (let cents = 1; cents <= 2000; cents++) {
        const shelf = new Big(cents).div(100);
        const dop = shelf.times(rate).round(2, Big.roundHalfUp).toFixed(2);
        if (!unitPriceInOtherCurrency(dop, rate).eq(shelf)) wrong.push(shelf.toFixed(2));
      }
      expect(wrong).toEqual([]);
    },
  );
});

describe('inPesos', () => {
  it('converts prices to four decimals and other amounts to the centavo, never percentages', () => {
    const priced = {
      lines: [
        line('2.49', {
          discount: { mode: 'amount', value: '0.33' },
          surcharge: { mode: 'percent', value: '10' },
          withholding: { isr: '1.01' },
        }),
      ],
      adjustments: [
        { mode: 'amount' as const, value: '1.01' },
        { mode: 'percent' as const, value: '5' },
      ],
    };

    expect(inPesos(priced, '58.5000')).toEqual({
      lines: [
        {
          ...priced.lines[0],
          unitPrice: '145.665',
          discount: { mode: 'amount', value: '19.31' },
          withholding: { itbis: undefined, isr: '59.09' },
        },
      ],
      adjustments: [
        { mode: 'amount', value: '59.09' },
        { mode: 'percent', value: '5' },
      ],
    });
  });

  // What a customer checks by hand: the price they saw, times the quantity.
  it.each(['58.5000', '63.2575', '58.1234', '74.9999'])(
    'states exactly price × quantity in the currency, at %s, up to 5,000 units',
    (rate) => {
      const wrong: string[] = [];
      for (let cents = 1; cents <= 3000; cents += 7) {
        const shelf = new Big(cents).div(100).toFixed(2);
        for (const quantity of ['1', '3', '1000', '5000']) {
          const { lines } = inPesos({ lines: [line(shelf)] }, rate);
          const stated = new Big(lines[0]!.unitPrice)
            .times(quantity)
            .round(2, Big.roundHalfUp)
            .div(rate)
            .round(2, Big.roundHalfUp);
          if (!stated.eq(new Big(shelf).times(quantity))) wrong.push(`${quantity} × ${shelf}`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );
});

describe('pricedInOtherCurrency', () => {
  const adjustment = (value: string) => ({
    kind: 'discount' as const,
    description: 'Cortesía',
    tax: 'itbis18' as const,
    mode: 'amount' as const,
    value,
    amount: value,
  });

  it('gives back what was priced in the currency', () => {
    const lines = [line('2.49', { discount: { mode: 'amount', value: '0.33' } })];
    // The net amount is the engine's, in DOP: only what the request states is converted.
    const discount = { ...adjustment('1.01'), amount: '59.09' };
    const pesos = inPesos({ lines, adjustments: [discount] }, '58.5000');

    expect(
      pricedInOtherCurrency({ lines: pesos.lines, adjustments: pesos.adjustments! }, '58.5000'),
    ).toMatchObject({ lines, adjustments: [{ value: '1.01', amount: '1.01' }] });
  });

  it.each([
    ['a price rounded to the centavo', { lines: [line('145.67')], adjustments: [] }],
    ['an adjustment', { lines: [line('145.665')], adjustments: [adjustment('100.00')] }],
  ])('is nothing when %s would not convert back to the same pesos', (_case, content) => {
    expect(pricedInOtherCurrency(content, '58.5000')).toBeUndefined();
  });
});

describe('generateEcfXml with another currency', () => {
  it.each(ECF_TYPES)('is valid against DGII’s XSD on type %s', async (type) => {
    const xml = generate(type, undefined, { currency: USD });

    expect(await dgiiXsdErrors(type, xml)).toEqual([]);
    expect(read(xml)).toMatchObject({ code: 'USD', rate: '58.5000' });
  });

  it.each(OTHER_CURRENCIES)('accepts %s, which DGII’s schema lists', async (code) => {
    const xml = generate('31', SINGLE_LINE, { currency: { code, rate: '0.0151' } });

    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
  });

  it('states every header amount where its DOP field is stated, each divided by the rate', () => {
    const xml = generate('31', MIXED_RATES, { currency: USD });

    expect(children(xml, 'OtraMoneda')).toEqual([
      'TipoMoneda=USD',
      'TipoCambio=58.5000',
      'MontoGravadoTotalOtraMoneda=64.96',
      'MontoGravado1OtraMoneda=59.83',
      'MontoGravado2OtraMoneda=4.28',
      'MontoGravado3OtraMoneda=0.85',
      'MontoExentoOtraMoneda=3.42',
      'TotalITBISOtraMoneda=11.45',
      'TotalITBIS1OtraMoneda=10.77',
      'TotalITBIS2OtraMoneda=0.68',
      'TotalITBIS3OtraMoneda=0.00',
      'MontoTotalOtraMoneda=79.83',
    ]);
  });

  it('states no header amount the document does not have, and nothing without a currency', () => {
    expect(children(generate('43', undefined, { currency: USD }), 'OtraMoneda')).toEqual([
      'TipoMoneda=USD',
      'TipoCambio=58.5000',
      'MontoExentoOtraMoneda=3.42',
      'MontoTotalOtraMoneda=3.42',
    ]);
    expect(generate('31', MIXED_RATES)).not.toContain('OtraMoneda');
  });

  it('divides as DGII’s own test set does, field by field and not by summing lines', () => {
    const xml = generate(
      '46',
      [
        line('450', { quantity: '150', tax: 'itbis0' }),
        line('200', { quantity: '100', tax: 'itbis0' }),
        line('250', { quantity: '120', tax: 'itbis0' }),
      ],
      { currency: { code: 'USD', rate: '57.0000' } },
    );

    expect(read(xml)).toMatchObject({
      totals: { taxed: '2061.40', itbis: '0.00', total: '2061.40' },
      lines: [{ amount: '1184.21' }, { amount: '350.88' }, { amount: '526.32' }],
    });
  });

  it('states each line’s price, discount, surcharge and amount, and each global adjustment', async () => {
    const xml = generate(
      '31',
      [
        line('146.25', {
          quantity: '3',
          discount: { mode: 'amount', value: '58.50' },
          surcharge: { mode: 'percent', value: '10' },
        }),
        line('585'),
      ],
      {
        currency: USD,
        adjustments: [
          {
            kind: 'discount',
            description: 'Cortesía',
            tax: 'itbis18',
            mode: 'amount',
            value: '117',
          },
        ],
      },
    );

    expect(await dgiiXsdErrors('31', xml)).toEqual([]);
    expect(read(xml)).toMatchObject({
      lines: [
        // 438.75 − 58.50 + 43.88 = 424.13, at 58.5.
        { unitPrice: '2.50', discount: '1.00', surcharge: '0.75', amount: '7.25' },
        { unitPrice: '10.00', amount: '10.00' },
      ],
      adjustments: [{ amount: '2.00' }],
    });
  });

  it('states the legal tip as the additional tax it is, with its rate', async () => {
    const xml = generate('32', [line('585', { legalTip: true })], { currency: USD });

    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
    expect(children(xml, 'OtraMoneda')).toContain('MontoImpuestoAdicionalOtraMoneda=1.00');
    expect(children(xml, 'ImpuestoAdicionalOtraMoneda')).toEqual([
      'TipoImpuestoOtraMoneda=001',
      'TasaImpuestoAdicionalOtraMoneda=10',
      'OtrosImpuestosAdicionalesOtraMoneda=1.00',
    ]);
    expect(read(xml)!.totals).toMatchObject({ legalTip: '1.00', total: '12.80' });
  });

  it('leaves out a tip that comes to nothing in the other currency, which DGII admits only above zero', async () => {
    const xml = generate('32', [line('0.10', { legalTip: true })], { currency: USD });

    expect(await dgiiXsdErrors('32', xml)).toEqual([]);
    expect(xml).not.toContain('ImpuestoAdicionalOtraMoneda');
    expect(read(xml)!.totals.legalTip).toBeUndefined();
  });

  it.each([
    ['the peso', { code: 'DOP', rate: '1' }, 'currency.code'],
    ['ISO’s yuan, which DGII does not list', { code: 'CNY', rate: '8' }, 'currency.code'],
    ['a rate of zero', { code: 'USD', rate: '0.0000' }, 'currency.rate'],
    ['a rate with 5 decimals', { code: 'USD', rate: '58.50001' }, 'currency.rate'],
    ['a rate with 4 integers', { code: 'USD', rate: '1000' }, 'currency.rate'],
  ])('refuses %s', (_case, currency, path) => {
    expect(() => generate('31', SINGLE_LINE, { currency: currency as never })).toThrow(
      expect.objectContaining({
        issues: [expect.objectContaining({ path })],
      }) as unknown,
    );
  });

  it('keeps the consumer-invoice summary as it is: its format has no other currency', async () => {
    const sign = signerFor(createTestP12());
    const summary = async (changes: Partial<EcfInvoice>) =>
      buildRfce(await signXml(generate('32', SINGLE_LINE, changes), sign)).xml;

    const foreign = await summary({ currency: USD });

    expect(foreign).not.toContain('OtraMoneda');
    const withoutCode = (xml: string) => xml.replace(/<CodigoSeguridadeCF>.*?<\//, '');
    expect(withoutCode(foreign)).toBe(withoutCode(await summary({})));
  });
});

describe('otherCurrencyOf another issuer’s document', () => {
  const ecf = (body: string) => read(`<ECF>${body}</ECF>`);
  const header =
    '<OtraMoneda><TipoMoneda>EUR</TipoMoneda><TipoCambio>65.1</TipoCambio><MontoTotalOtraMoneda>10.00</MontoTotalOtraMoneda></OtraMoneda>';

  it('lists lines and adjustments only when all of them are stated', () => {
    const priced =
      '<Item><OtraMonedaDetalle><PrecioOtraMoneda>10</PrecioOtraMoneda><MontoItemOtraMoneda>10</MontoItemOtraMoneda></OtraMonedaDetalle></Item>';

    expect(ecf(`${header}${priced}<Item/><DescuentoORecargo/>`)).toEqual({
      code: 'EUR',
      rate: '65.1',
      totals: { total: '10.00' },
      lines: [],
      adjustments: [],
    });
  });

  it('is nothing without a rate or a total', () => {
    expect(ecf('<OtraMoneda><TipoMoneda>EUR</TipoMoneda></OtraMoneda>')).toBeUndefined();
    expect(ecf('')).toBeUndefined();
  });
});
