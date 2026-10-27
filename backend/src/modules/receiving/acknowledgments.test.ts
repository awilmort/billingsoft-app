import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { signerFor, verifiesXmlSignature } from '../../../test/xmlSignature';
import { signXml } from '../dgii/xmlSignature';
import { buildAcecf } from './acecf';
import { buildArecf, NOT_RECEIVED_REASONS, type NotReceivedReason } from './arecf';

const IDENTITY = { issuerRnc: '130000009', buyerRnc: '101000001', encf: 'E310000000042' };
const AT = new Date('2026-10-22T14:30:05Z');
const certificate = createTestP12();

describe('buildArecf', () => {
  it('acknowledges a received e-CF, valid against DGII’s ARECF schema, signed too', async () => {
    const arecf = buildArecf({ identity: IDENTITY, at: AT });

    expect(arecf).toBe(
      '<?xml version="1.0" encoding="utf-8"?><ARECF><DetalleAcusedeRecibo><Version>1.0</Version>' +
        '<RNCEmisor>130000009</RNCEmisor><RNCComprador>101000001</RNCComprador>' +
        '<eNCF>E310000000042</eNCF><Estado>0</Estado>' +
        '<FechaHoraAcuseRecibo>22-10-2026 10:30:05</FechaHoraAcuseRecibo>' +
        '</DetalleAcusedeRecibo></ARECF>',
    );
    expect(await dgiiXsdErrors('ARECF', arecf)).toEqual([]);
    const signed = await signXml(arecf, signerFor(certificate));
    expect(await dgiiXsdErrors('ARECF', signed, { signed: true })).toEqual([]);
    expect(verifiesXmlSignature(signed, certificate.certificateDer)).toBe(true);
  });

  it.each(Object.entries(NOT_RECEIVED_REASONS))(
    'states an e-CF not received for %s, with its code %i',
    async (reason, code) => {
      const arecf = buildArecf({
        identity: IDENTITY,
        notReceived: reason as NotReceivedReason,
        at: AT,
      });

      expect(arecf).toContain(`<Estado>1</Estado><CodigoMotivoNoRecibido>${code}<`);
      expect(await dgiiXsdErrors('ARECF', arecf)).toEqual([]);
    },
  );
});

describe('buildAcecf', () => {
  const DOCUMENT = {
    issuerRnc: '130000009',
    encf: 'E310000000042',
    issuedOn: '2026-10-22',
    total: '2950',
    buyerRnc: '101000001',
    at: AT,
  };

  it('approves a document, valid against DGII’s ACECF schema, signed too', async () => {
    const acecf = buildAcecf({ ...DOCUMENT, decision: 'approved' });

    expect(acecf).toBe(
      '<?xml version="1.0" encoding="utf-8"?><ACECF><DetalleAprobacionComercial>' +
        '<Version>1.0</Version><RNCEmisor>130000009</RNCEmisor><eNCF>E310000000042</eNCF>' +
        '<FechaEmision>22-10-2026</FechaEmision><MontoTotal>2950.00</MontoTotal>' +
        '<RNCComprador>101000001</RNCComprador><Estado>1</Estado>' +
        '<FechaHoraAprobacionComercial>22-10-2026 10:30:05</FechaHoraAprobacionComercial>' +
        '</DetalleAprobacionComercial></ACECF>',
    );
    expect(await dgiiXsdErrors('ACECF', acecf)).toEqual([]);
    const signed = await signXml(acecf, signerFor(certificate));
    expect(await dgiiXsdErrors('ACECF', signed, { signed: true })).toEqual([]);
  });

  it('rejects a document with its reason, escaped', async () => {
    const acecf = buildAcecf({
      ...DOCUMENT,
      decision: 'rejected',
      reason: 'Cantidad < pedida & precio "incorrecto"',
    });

    expect(acecf).toContain(
      '<Estado>2</Estado><DetalleMotivoRechazo>Cantidad &lt; pedida &amp; precio &quot;incorrecto&quot;</DetalleMotivoRechazo>',
    );
    expect(await dgiiXsdErrors('ACECF', acecf)).toEqual([]);
  });

  it('refuses a rejection without a reason, and an approval with one', () => {
    expect(() => buildAcecf({ ...DOCUMENT, decision: 'rejected' })).toThrow(/reason/);
    expect(() => buildAcecf({ ...DOCUMENT, decision: 'approved', reason: 'x' })).toThrow(/reason/);
  });
});
