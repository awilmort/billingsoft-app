import type { EcfType } from '@billingsoft/shared';
import { DOMImplementation } from '@xmldom/xmldom';
import { serializeElement, XML_DECLARATION } from '../dgii/xmlWriter';
import { dgiiDateTime, elementBuilder } from '../ecf/ecfXml';
import { encfOf } from './sequences.service';

/**
 * The e-NCF cancellation (ANECF, implementation plan 4.2), per DGII's "Formato Anulación de e-NCF"
 * v1.0 and `ANECF v.1.0.xsd`: who cancels, how many, when, and the ranges, one line per document
 * type. Unsigned: it is signed like every document BillingSoft sends (xmlSignature.ts).
 */

/** At most this many document types (lines) and ranges per type, per DGII's schema. */
export const MAX_ANECF_LINES = 10;
export const MAX_ANECF_RANGES_PER_LINE = 10_000;

export interface NumberRange {
  from: number;
  to: number;
}

export interface AnecfLine {
  documentType: EcfType;
  ranges: NumberRange[];
}

export const rangeSize = ({ from, to }: NumberRange) => to - from + 1;

const lineCount = (line: AnecfLine) => line.ranges.reduce((sum, r) => sum + rangeSize(r), 0);

/** The unsigned ANECF cancelling `lines` for the issuer `issuerRnc`, generated at `at`. */
export function buildAnecf({
  issuerRnc,
  lines,
  at,
}: {
  issuerRnc: string;
  lines: AnecfLine[];
  at: Date;
}): string {
  if (lines.length === 0 || lines.length > MAX_ANECF_LINES) {
    throw new Error(`An ANECF has 1 to ${MAX_ANECF_LINES} lines, not ${lines.length}`);
  }
  for (const line of lines) {
    if (line.ranges.length === 0 || line.ranges.length > MAX_ANECF_RANGES_PER_LINE) {
      throw new Error(`An ANECF line has 1 to ${MAX_ANECF_RANGES_PER_LINE} ranges`);
    }
  }

  const document = new DOMImplementation().createDocument(null, 'ANECF', null);
  const { node, leaf, required } = elementBuilder(document);
  const total = lines.reduce((sum, line) => sum + lineCount(line), 0);

  const root = document.documentElement!;
  root.appendChild(
    required(
      node(
        'Encabezado',
        leaf('Version', '1.0'),
        leaf('RncEmisor', issuerRnc),
        leaf('CantidadeNCFAnulados', total),
        leaf('FechaHoraAnulacioneNCF', dgiiDateTime(at)),
      ),
      'Encabezado',
    ),
  );
  root.appendChild(
    required(
      node(
        'DetalleAnulacion',
        ...lines.map((line, index) =>
          node(
            'Anulacion',
            leaf('NoLinea', index + 1),
            leaf('TipoeCF', line.documentType),
            node(
              'TablaRangoSecuenciasAnuladaseNCF',
              ...line.ranges.map(({ from, to }) =>
                node(
                  'Secuencias',
                  leaf('SecuenciaeNCFDesde', encfOf(line.documentType, from)),
                  leaf('SecuenciaeNCFHasta', encfOf(line.documentType, to)),
                ),
              ),
            ),
            leaf('CantidadeNCFAnulados', lineCount(line)),
          ),
        ),
      ),
      'DetalleAnulacion',
    ),
  );
  return XML_DECLARATION + serializeElement(root);
}
