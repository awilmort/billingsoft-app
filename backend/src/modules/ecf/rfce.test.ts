import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { signerFor } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
import type { EcfInvoiceLine } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';
import { buildRfce, ecfFacts, requiresSummary, RfceError, securityCode } from './rfce';

const signDigest = signerFor(createTestP12());

/** A signed e-CF of `type` with `lines`, as the e-CF signing service would return it. */
async function signedEcf(type: '31' | '32', lines: EcfInvoiceLine[], buyerRnc?: string) {
  const invoice = unsignedInvoice(type, lines, {
    buyer: { rnc: buyerRnc, razonSocial: 'Ana Pérez & Hijos' },
  });
  const { xml } = generateEcfXml({ ...invoice, signedAt: new Date('2026-10-22T14:05:09Z') });
  return signXml(xml, signDigest);
}

const children = (xml: string, section: string) =>
  Array.from(
    new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(section)[0]!.childNodes,
  ).map((node) => `${node.nodeName}=${node.textContent}`);

/** A line whose total, with 18% ITBIS, is exactly `total`. */
const lineTotalling = (total: string): EcfInvoiceLine[] => [
  { ...SINGLE_LINE[0]!, unitPrice: (Number(total) / 1.18).toFixed(2) },
];

describe('buildRfce', () => {
  it.each([
    ['a single line', SINGLE_LINE],
    ['several lines at every rate', MIXED_RATES],
  ])(
    'summarizes a type-32 e-CF with %s, valid against DGII’s RFCE schema',
    async (_case, lines) => {
      const ecf = await signedEcf('32', lines);

      const rfce = buildRfce(ecf);

      expect(await dgiiXsdErrors('RFCE', rfce.xml)).toEqual([]);
      expect(rfce.fileName).toBe('131000001E320000000001.xml');
    },
  );

  it('copies what DGII asks for from the e-CF, and its security code', async () => {
    const ecf = await signedEcf('32', MIXED_RATES, '101000002');

    const { xml } = buildRfce(ecf);

    expect(children(xml, 'IdDoc')).toEqual([
      'TipoeCF=32',
      'eNCF=E320000000001',
      'TipoIngresos=01',
      'TipoPago=1',
    ]);
    expect(children(xml, 'Emisor')).toEqual([
      'RNCEmisor=131000001',
      'RazonSocialEmisor=BillingSoft, S.R.L.',
      'FechaEmision=22-10-2026',
    ]);
    expect(children(xml, 'Comprador')).toEqual([
      'RNCComprador=101000002',
      'RazonSocialComprador=Ana Pérez & Hijos',
    ]);
    // Every amount of the e-CF's totals; the tax rates (ITBIS1–3) are not part of the summary.
    expect(children(xml, 'Totales')).toEqual(
      children(ecf, 'Totales').filter((field) => !/^ITBIS\d=/.test(field)),
    );
    expect(children(xml, 'CodigoSeguridadeCF')).toEqual([`#text=${securityCode(ecf)}`]);
    expect(xml).toContain('Ana Pérez &amp; Hijos');
  });

  it('summarizes the legal tip as an additional tax, without its rate', async () => {
    const tipped = SINGLE_LINE.map((line) => ({ ...line, legalTip: true }));
    const ecf = await signedEcf('32', tipped, '101000002');

    const rfce = buildRfce(ecf);

    expect(children(rfce.xml, 'Totales')).toEqual([
      'MontoGravadoTotal=2500.00',
      'MontoGravadoI1=2500.00',
      'TotalITBIS=450.00',
      'TotalITBIS1=450.00',
      'MontoImpuestoAdicional=250.00',
      'ImpuestosAdicionales=001250.00',
      'MontoTotal=3200.00',
    ]);
    expect(rfce.xml).not.toContain('TasaImpuestoAdicional');
    expect(await dgiiXsdErrors('RFCE', rfce.xml)).toEqual([]);
  });

  it('summarizes an anonymous consumer invoice with an empty buyer section', async () => {
    const invoice = unsignedInvoice('32', SINGLE_LINE, { buyer: undefined });
    const { xml } = generateEcfXml({ ...invoice, signedAt: new Date('2026-10-22T14:05:09Z') });

    const rfce = buildRfce(await signXml(xml, signDigest));

    expect(children(rfce.xml, 'Comprador')).toEqual([]);
    expect(await dgiiXsdErrors('RFCE', rfce.xml)).toEqual([]);
  });

  it.each([
    ['a type 31', () => signedEcf('31', SINGLE_LINE, '101000002')],
    ['a type 32 of DOP 250,000', () => signedEcf('32', lineTotalling('250000'), '101000002')],
  ])('refuses %s, which DGII receives in full', async (_case, ecf) => {
    await expect(ecf().then(buildRfce)).rejects.toThrow(RfceError);
  });

  it('refuses an unsigned e-CF: it has no security code', () => {
    const { xml } = generateEcfXml({
      ...unsignedInvoice('32', SINGLE_LINE),
      signedAt: new Date('2026-10-22T14:05:09Z'),
    });

    expect(() => buildRfce(xml)).toThrow('The document is not signed');
  });
});

describe('requiresSummary', () => {
  it.each([
    ['32', '249999.99', true],
    ['32', '250000.00', false],
    ['32', '1000000.00', false],
    ['31', '118.00', false],
  ])('type %s totalling %s: %s', async (type, total, expected) => {
    const ecf = await signedEcf(type as '31' | '32', lineTotalling(total), '101000002');
    const facts = ecfFacts(ecf);

    expect(facts.total.toFixed(2)).toBe(total);
    expect(requiresSummary(facts)).toBe(expected);
  });
});

describe('securityCode', () => {
  it('is the first six characters of the SignatureValue', async () => {
    const ecf = await signedEcf('32', SINGLE_LINE);
    const signatureValue = /<SignatureValue>([^<]+)</.exec(ecf)![1]!;

    expect(securityCode(ecf)).toBe(signatureValue.slice(0, 6));
    expect(securityCode(ecf)).toHaveLength(6);
  });
});
