import { describe, expect, it } from 'vitest';
import { signedAcecf, signedEcfFrom } from '../../../test/peers';
import { buildAcecf, type AcecfInput } from './acecf';
import { parsePeerXml, PeerXmlError, readAcecf, readEcfIdentity, readReceivedEcf } from './peerXml';

const BUYER = '101000001';
const AT = new Date('2026-10-22T14:30:00Z');

const ecfRoot = async (options?: Parameters<typeof signedEcfFrom>[1]) =>
  parsePeerXml(await signedEcfFrom(BUYER, options), 'ECF');

describe('parsePeerXml', () => {
  it('answers the root of a well-formed document of the expected format', () => {
    expect(parsePeerXml('<?xml version="1.0"?><ECF><a/></ECF>', 'ECF').localName).toBe('ECF');
  });

  it.each([
    ['malformed XML', '<ECF><a></ECF>', 'El archivo no es un XML válido.'],
    ['text', 'factura', 'El archivo no es un XML válido.'],
    ['an empty document', '', 'El archivo no es un XML válido.'],
    ['another format', '<ACECF/>', 'El XML no es un ECF.'],
    [
      'a DOCTYPE, which could expand entities',
      '<!DOCTYPE ECF [<!ENTITY a "aaaa">]><ECF>&a;</ECF>',
      'El XML no puede declarar un DOCTYPE.',
    ],
    ['a lowercase doctype', '<!doctype ECF><ECF/>', 'El XML no puede declarar un DOCTYPE.'],
  ])('refuses %s', (_case, xml, message) => {
    expect(() => parsePeerXml(xml, 'ECF')).toThrow(new PeerXmlError(message));
  });
});

describe('readReceivedEcf', () => {
  it('reads what BillingSoft keeps of an e-CF', async () => {
    expect(readReceivedEcf(await ecfRoot())).toEqual({
      type: '31',
      encf: 'E310000000042',
      issuerRnc: '130000009',
      issuerName: 'Suplidora Externa, S.R.L.',
      issuedOn: '2026-10-22',
      buyerRnc: BUYER,
      total: '2950.00',
      itbisTotal: '450.00',
    });
  });

  it('reads the NCF a note modifies', async () => {
    const note = readReceivedEcf(await ecfRoot({ type: '34' }));

    expect(note).toMatchObject({ type: '34', referencedNcf: 'E310000000001' });
  });

  it('reads each field from its place, not from anywhere in the document', async () => {
    // An RNCComprador outside Encabezado/Comprador is not the buyer.
    const xml = (await signedEcfFrom(BUYER)).replace(
      /<Comprador>.*?<\/Comprador>/,
      '<Comprador><RazonSocialComprador>X</RazonSocialComprador></Comprador>',
    );
    const root = parsePeerXml(
      xml.replace('</ECF>', `<Extra><RNCComprador>${BUYER}</RNCComprador></Extra></ECF>`),
      'ECF',
    );

    expect(readEcfIdentity(root)).toBeNull();
    expect(() => readReceivedEcf(root)).toThrow(/RNCComprador/);
  });

  it.each([
    [
      'a type that is not its e-NCF’s',
      (xml: string) => xml.replace('<TipoeCF>31<', '<TipoeCF>32<'),
      /: eNCF\./,
    ],
    [
      'a date that does not exist',
      (xml: string) => xml.replace('<FechaEmision>22-10-2026<', '<FechaEmision>31-02-2026<'),
      /FechaEmision/,
    ],
    [
      'an amount with three decimals',
      (xml: string) => xml.replace('<MontoTotal>2950.00<', '<MontoTotal>2950.001<'),
      /MontoTotal/,
    ],
    [
      'no issuer name',
      (xml: string) => xml.replace(/<RazonSocialEmisor>[^<]*<\/RazonSocialEmisor>/, ''),
      /RazonSocialEmisor/,
    ],
  ])('refuses %s', async (_case, change, field) => {
    const root = parsePeerXml(change(await signedEcfFrom(BUYER)), 'ECF');

    expect(() => readReceivedEcf(root)).toThrow(field);
  });
});

describe('readEcfIdentity', () => {
  it('reads who issued an e-CF, to whom, and its e-NCF, even when the rest is unusable', async () => {
    const xml = (await signedEcfFrom(BUYER)).replace(/<Totales>.*<\/Totales>/, '');

    expect(readEcfIdentity(parsePeerXml(xml, 'ECF'))).toEqual({
      issuerRnc: '130000009',
      buyerRnc: BUYER,
      encf: 'E310000000042',
    });
  });

  it('answers null without a buyer RNC', async () => {
    const xml = (await signedEcfFrom(BUYER)).replace(/<RNCComprador>[^<]*<\/RNCComprador>/, '');

    expect(readEcfIdentity(parsePeerXml(xml, 'ECF'))).toBeNull();
  });
});

describe('readAcecf', () => {
  const APPROVAL: AcecfInput = {
    issuerRnc: '131000001',
    encf: 'E310000000001',
    issuedOn: '2026-10-22',
    total: '2950',
    buyerRnc: '130000009',
    decision: 'approved',
    at: AT,
  };

  it('reads an approval', async () => {
    expect(readAcecf(parsePeerXml(await signedAcecf(APPROVAL), 'ACECF'))).toEqual({
      issuerRnc: '131000001',
      encf: 'E310000000001',
      issuedOn: '2026-10-22',
      total: '2950.00',
      buyerRnc: '130000009',
      decision: 'approved',
      decidedAt: '22-10-2026 10:30:00',
    });
  });

  it('reads a rejection and its reason', async () => {
    const xml = await signedAcecf({
      ...APPROVAL,
      decision: 'rejected',
      reason: 'Precio incorrecto',
    });

    expect(readAcecf(parsePeerXml(xml, 'ACECF'))).toMatchObject({
      decision: 'rejected',
      reason: 'Precio incorrecto',
    });
  });

  it.each([
    [
      'a rejection without its reason',
      (xml: string) => xml.replace('<Estado>1<', '<Estado>2<'),
      /DetalleMotivoRechazo/,
    ],
    [
      'a state DGII does not define',
      (xml: string) => xml.replace('<Estado>1<', '<Estado>3<'),
      /: Estado\./,
    ],
    [
      'another version',
      (xml: string) => xml.replace('<Version>1.0<', '<Version>2.0<'),
      /: Version\./,
    ],
    [
      'no decision time',
      (xml: string) =>
        xml.replace(/<FechaHoraAprobacionComercial>[^<]*<\/FechaHoraAprobacionComercial>/, ''),
      /FechaHoraAprobacionComercial/,
    ],
  ])('refuses %s', (_case, change, field) => {
    const root = parsePeerXml(change(buildAcecf(APPROVAL)), 'ACECF');

    expect(() => readAcecf(root)).toThrow(field);
  });
});
