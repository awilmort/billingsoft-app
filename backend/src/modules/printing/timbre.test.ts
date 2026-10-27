import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import {
  encodeSecurityCode,
  timbreQr,
  timbreUrl,
  TIMBRE_QR_VERSION,
  type TimbreFacts,
} from './timbre';

const FACTS: TimbreFacts = {
  issuerRnc: '131000001',
  buyerRnc: '101000002',
  encf: 'E310000000001',
  issuedOn: '22-10-2026',
  total: '2950.00',
  signedAt: '22-10-2026 10:05:09',
  securityCode: 'Ab+3x/',
  summarized: false,
};

/** Draws a QR code's modules as a phone camera would see them (4 px each, 4 modules of margin). */
function decode(qr: ReturnType<typeof timbreQr>): string | undefined {
  const scale = 4;
  const margin = 4;
  const side = (qr.modules.size + 2 * margin) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const row = Math.floor(y / scale) - margin;
      const column = Math.floor(x / scale) - margin;
      const inside = row >= 0 && column >= 0 && row < qr.modules.size && column < qr.modules.size;
      if (inside && qr.modules.get(row, column)) {
        pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
      }
    }
  }
  return jsQR(pixels, side, side)?.data;
}

describe('timbreUrl', () => {
  it('points an e-CF at Consulta timbre, with every parameter DGII lists', () => {
    expect(timbreUrl('testecf', FACTS)).toBe(
      'https://ecf.dgii.gov.do/testecf/ConsultaTimbre?RncEmisor=131000001&RncComprador=101000002' +
        '&ENCF=E310000000001&FechaEmision=22-10-2026&MontoTotal=2950.00' +
        '&FechaFirma=22-10-2026%2010:05:09&CodigoSeguridad=Ab%2B3x%2F',
    );
  });

  it('leaves out the buyer’s RNC of a document that has none', () => {
    expect(timbreUrl('ecf', { ...FACTS, buyerRnc: undefined })).toBe(
      'https://ecf.dgii.gov.do/ecf/ConsultaTimbre?RncEmisor=131000001' +
        '&ENCF=E310000000001&FechaEmision=22-10-2026&MontoTotal=2950.00' +
        '&FechaFirma=22-10-2026%2010:05:09&CodigoSeguridad=Ab%2B3x%2F',
    );
  });

  it('points a summarized consumer invoice at Consulta timbre FC, with its four parameters', () => {
    expect(timbreUrl('certecf', { ...FACTS, encf: 'E320000000064', summarized: true })).toBe(
      'https://fc.dgii.gov.do/certecf/ConsultaTimbreFC?RncEmisor=131000001' +
        '&ENCF=E320000000064&MontoTotal=2950.00&CodigoSeguridad=Ab%2B3x%2F',
    );
  });
});

describe('encodeSecurityCode', () => {
  it('writes every character DGII reserves as its hexadecimal reference', () => {
    expect(encodeSecurityCode(` !#$&'()*+,/:;=?@[]"-.<>`)).toBe(
      '%20%21%23%24%26%27%28%29%2A%2B%2C%2F%3A%3B%3D%3F%40%5B%5D%22%2D%2E%3C%3E',
    );
  });

  it('leaves letters and digits alone', () => {
    expect(encodeSecurityCode('dcp79Q')).toBe('dcp79Q');
  });
});

describe('timbreQr', () => {
  it('uses DGII’s version 8 for a URL that fits it, and it scans', () => {
    const url = timbreUrl('testecf', { ...FACTS, summarized: true });

    const qr = timbreQr(url);

    expect(qr.version).toBe(TIMBRE_QR_VERSION);
    expect(decode(qr)).toBe(url);
  });

  it('uses the smallest version that holds an e-CF’s longer URL, and it scans', () => {
    const url = timbreUrl('testecf', { ...FACTS, buyerRnc: '00100000001', total: '1234567890.12' });

    const qr = timbreQr(url);

    expect(qr.version).toBeGreaterThan(TIMBRE_QR_VERSION);
    expect(decode(qr)).toBe(url);
  });
});
