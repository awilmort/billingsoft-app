import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readWorkbook } from './workbook';

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/**
 * A workbook with `sheets` (name → worksheet XML) and shared strings (the inside of each `si`), as
 * Excel lays one out.
 */
function workbook(sheets: Record<string, string>, sharedStrings: string[] = []): Uint8Array {
  const names = Object.keys(sheets);
  return zipSync({
    'xl/workbook.xml': strToU8(
      `<workbook ${MAIN} ${REL}><sheets>${names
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
    'xl/sharedStrings.xml': strToU8(
      `<sst ${MAIN}>${sharedStrings.map((item) => `<si>${item}</si>`).join('')}</sst>`,
    ),
    ...Object.fromEntries(
      names.map((name, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        strToU8(`<worksheet ${MAIN}><sheetData>${sheets[name]}</sheetData></worksheet>`),
      ]),
    ),
  });
}

/** `0` → `A`, `26` → `AA`. */
function columnName(index: number): string {
  return index < 26
    ? String.fromCharCode(65 + index)
    : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));
}

describe('readWorkbook', () => {
  it('reads each sheet by name as records keyed by its header row', () => {
    const sheets = readWorkbook(
      workbook(
        {
          ECF: `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
                <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>`,
          RFCE: `<row r="1"><c r="A1" t="s"><v>0</v></c></row>
                 <row r="2"><c r="A2" t="s"><v>4</v></c></row>`,
        },
        ['ENCF', 'MontoTotal', 'E310000000001', '7080.00', 'E320000000011'].map(
          (text) => `<t>${text}</t>`,
        ),
      ),
    );

    expect(sheets).toEqual({
      ECF: [{ ENCF: 'E310000000001', MontoTotal: '7080.00' }],
      RFCE: [{ ENCF: 'E320000000011' }],
    });
  });

  it('reads numbers, inline strings and rich-text strings as the text they show', () => {
    const sheets = readWorkbook(
      workbook(
        {
          S: `<row r="1"><c r="A1" t="inlineStr"><is><t>Number</t></is></c>
                         <c r="B1" t="inlineStr"><is><t>Rich</t></is></c>
                         <c r="C1" t="inlineStr"><is><t>Inline</t></is></c></row>
              <row r="2"><c r="A2"><v>57.5</v></c>
                         <c r="B2" t="s"><v>0</v></c>
                         <c r="C2" t="inlineStr"><is><t>Silla</t></is></c></row>`,
        },
        ['<r><t>Plan </t></r><r><t>Pro</t></r>'],
      ),
    );

    expect(sheets.S).toEqual([{ Number: '57.5', Rich: 'Plan Pro', Inline: 'Silla' }]);
  });

  it('keeps empty cells and trailing columns empty, and trims header names', () => {
    const sheets = readWorkbook(
      workbook(
        {
          S: `<row r="1"><c r="A1" t="inlineStr"><is><t>A</t></is></c>
                         <c r="B1" t="inlineStr"><is><t>B </t></is></c>
                         <c r="D1" t="inlineStr"><is><t>D</t></is></c></row>
              <row r="2"><c r="A2" t="inlineStr"><is><t>1</t></is></c>
                         <c r="D2" t="inlineStr"><is><t>4</t></is></c></row>`,
        },
        [],
      ),
    );

    expect(sheets.S).toEqual([{ A: '1', B: '', D: '4' }]);
  });

  it('reads columns past Z', () => {
    const sheets = readWorkbook(
      workbook({
        S: `<row r="1"><c r="AA1" t="inlineStr"><is><t>H</t></is></c></row>
            <row r="2"><c r="AA2" t="inlineStr"><is><t>v</t></is></c></row>`,
      }),
    );

    expect(sheets.S).toEqual([{ H: 'v' }]);
  });

  it('skips rows with nothing in them', () => {
    const sheets = readWorkbook(
      workbook({
        S: `<row r="1"><c r="A1" t="inlineStr"><is><t>H</t></is></c></row>
            <row r="2"/>
            <row r="3"><c r="A3" t="inlineStr"><is><t>v</t></is></c></row>`,
      }),
    );

    expect(sheets.S).toEqual([{ H: 'v' }]);
  });

  it('decodes the characters XML escapes', () => {
    const sheets = readWorkbook(
      workbook(
        {
          S: `<row r="1"><c r="A1" t="inlineStr"><is><t>H</t></is></c><c r="B1" t="inlineStr"><is><t>I</t></is></c></row>
              <row r="2"><c r="A2" t="inlineStr"><is><t>A &amp; B &lt;C&gt;</t></is></c><c r="B2" t="s"><v>0</v></c></row>`,
        },
        ['<t>&quot;Niño&quot; &#38; Cía</t>'],
      ),
    );

    expect(sheets.S).toEqual([{ H: 'A & B <C>', I: '"Niño" & Cía' }]);
  });

  it('reads a sheet as wide as DGII’s data set, where nearly every cell is empty', () => {
    const columns = 5_215;
    const cell = (row: number, column: number, text?: string) =>
      text === undefined
        ? `<c r="${columnName(column)}${row}" s="1"/>`
        : `<c r="${columnName(column)}${row}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const row = (number: number, text: (column: number) => string | undefined) =>
      `<row r="${number}">${Array.from({ length: columns }, (_, column) => cell(number, column, text(column))).join('')}</row>`;
    const rows = [
      row(1, (column) => (column % 1000 === 0 ? `Column${column}` : undefined)),
      ...Array.from({ length: 25 }, (_, index) =>
        row(index + 2, (column) => (column % 1000 === 0 ? `${index}-${column}` : undefined)),
      ),
    ].join('');

    const { S } = readWorkbook(workbook({ S: rows }));

    expect(S).toHaveLength(25);
    expect(S![24]).toEqual({
      Column0: '24-0',
      Column1000: '24-1000',
      Column2000: '24-2000',
      Column3000: '24-3000',
      Column4000: '24-4000',
      Column5000: '24-5000',
    });
  });

  it('refuses a column named twice, which would silently lose a value', () => {
    expect(() =>
      readWorkbook(
        workbook({
          S: `<row r="1"><c r="A1" t="inlineStr"><is><t>H</t></is></c>
                         <c r="B1" t="inlineStr"><is><t>H</t></is></c></row>`,
        }),
      ),
    ).toThrow('named twice');
  });

  it('refuses a file that is not a workbook', () => {
    expect(() => readWorkbook(zipSync({ 'readme.txt': strToU8('hi') }))).toThrow('Not a workbook');
  });
});
