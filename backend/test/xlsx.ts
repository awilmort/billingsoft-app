import { strToU8, zipSync } from 'fflate';
import type { SheetRow } from '../src/modules/certification/workbook';

/** `0` → `A`, `26` → `AA`. */
function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** An .xlsx with one sheet per entry, the columns being every name the sheet's rows use. */
export function xlsxOf(sheets: Record<string, SheetRow[]>): Uint8Array {
  const names = Object.keys(sheets);
  const main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const cell = (column: number, row: number, text: string) =>
    `<c r="${columnName(column)}${row}" t="inlineStr"><is><t>${escape(text)}</t></is></c>`;
  const sheetXml = (rows: SheetRow[]) => {
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const lines = [
      columns.map((name, index) => cell(index, 1, name)),
      ...rows.map((row, r) => columns.map((name, index) => cell(index, r + 2, row[name] ?? ''))),
    ];
    return lines.map((cells, i) => `<row r="${i + 1}">${cells.join('')}</row>`).join('');
  };
  return zipSync({
    'xl/workbook.xml': strToU8(
      `<workbook ${main} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
        .map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join('')}</Relationships>`,
    ),
    ...Object.fromEntries(
      names.map((name, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        strToU8(`<worksheet ${main}><sheetData>${sheetXml(sheets[name]!)}</sheetData></worksheet>`),
      ]),
    ),
  });
}
