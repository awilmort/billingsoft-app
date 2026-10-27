import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { buildAnecf } from './anecf';

const at = new Date('2026-10-22T14:05:09Z');

const textsOf = (xml: string, tag: string) =>
  Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(tag)).map(
    (element) => element.textContent,
  );

describe('buildAnecf', () => {
  it('writes DGII’s cancellation, one line per type, valid against DGII’s ANECF schema', async () => {
    const xml = buildAnecf({
      issuerRnc: '131000001',
      at,
      lines: [
        {
          documentType: '31',
          ranges: [
            { from: 1, to: 1 },
            { from: 5, to: 50 },
          ],
        },
        { documentType: '32', ranges: [{ from: 10, to: 46 }] },
      ],
    });

    expect(await dgiiXsdErrors('ANECF', xml)).toEqual([]);
    // DGII's own example: 1 + 46 type-31 numbers.
    expect(textsOf(xml, 'CantidadeNCFAnulados')).toEqual(['84', '47', '37']);
    expect(textsOf(xml, 'NoLinea')).toEqual(['1', '2']);
    expect(textsOf(xml, 'SecuenciaeNCFDesde')).toEqual([
      'E310000000001',
      'E310000000005',
      'E320000000010',
    ]);
    expect(textsOf(xml, 'SecuenciaeNCFHasta')).toEqual([
      'E310000000001',
      'E310000000050',
      'E320000000046',
    ]);
    expect(textsOf(xml, 'FechaHoraAnulacioneNCF')).toEqual(['22-10-2026 10:05:09']);
    expect(textsOf(xml, 'RncEmisor')).toEqual(['131000001']);
  });

  it.each([
    ['no lines', []],
    [
      'eleven lines',
      Array.from({ length: 11 }, () => ({
        documentType: '31' as const,
        ranges: [{ from: 1, to: 1 }],
      })),
    ],
    ['a line without ranges', [{ documentType: '31' as const, ranges: [] }]],
  ])('refuses %s', (_case, lines) => {
    expect(() => buildAnecf({ issuerRnc: '131000001', at, lines })).toThrow();
  });
});
