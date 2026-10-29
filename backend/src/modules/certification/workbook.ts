import { strFromU8, unzipSync } from 'fflate';
import { DOMParser, type Element } from '@xmldom/xmldom';

/**
 * Reads the sheets of an `.xlsx` as DGII hands out its test data set: the first row names the
 * columns, every other row is a record, and a cell holds the text it shows. Only what that needs is
 * read (shared and inline strings, numbers): no formulas, styles or dates.
 */

export type SheetRow = Record<string, string>;

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const parse = (files: Record<string, Uint8Array>, path: string) => {
  const file = files[path];
  if (!file) throw new Error(`Not a workbook: ${path} is missing`);
  return new DOMParser().parseFromString(strFromU8(file), 'text/xml').documentElement!;
};

const elements = (parent: Element, name: string) =>
  Array.from(parent.getElementsByTagNameNS(MAIN_NS, name));

/** The text of a string item (`si`) or inline string (`is`): its `t` runs, rich or not. */
const textOf = (item: Element) =>
  elements(item, 't')
    .map((t) => t.textContent ?? '')
    .join('');

/** `A` → 0, `B` → 1, … `AA` → 26. */
function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0];
  if (!letters) throw new Error(`Not a cell reference: ${reference}`);
  return [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function readRows(sheet: Element, sharedStrings: string[]): string[][] {
  return elements(sheet, 'row').map((row) => {
    const cells: string[] = [];
    for (const cell of elements(row, 'c')) {
      const type = cell.getAttribute('t');
      const value = elements(cell, 'v')[0]?.textContent ?? undefined;
      const text =
        type === 'inlineStr' ? textOf(cell) : type === 's' ? sharedStrings[Number(value)] : value;
      if (text !== undefined) cells[columnIndex(cell.getAttribute('r') ?? '')] = text;
    }
    return Array.from(cells, (cell) => cell ?? '');
  });
}

/** Each sheet of the workbook by name, as records keyed by the header row (trimmed). */
export function readWorkbook(xlsx: Uint8Array): Record<string, SheetRow[]> {
  const files = unzipSync(xlsx);
  const sharedStrings = files['xl/sharedStrings.xml']
    ? elements(parse(files, 'xl/sharedStrings.xml'), 'si').map(textOf)
    : [];
  const targets = new Map(
    Array.from(parse(files, 'xl/_rels/workbook.xml.rels').getElementsByTagName('Relationship')).map(
      (relationship) => [
        relationship.getAttribute('Id'),
        relationship.getAttribute('Target')?.replace(/^\/?(xl\/)?/, 'xl/'),
      ],
    ),
  );

  const sheets: Record<string, SheetRow[]> = {};
  for (const sheet of elements(parse(files, 'xl/workbook.xml'), 'sheet')) {
    const name = sheet.getAttribute('name')!;
    const path = targets.get(sheet.getAttributeNS(REL_NS, 'id'));
    if (!path) throw new Error(`Sheet ${name} has no worksheet`);
    const [header = [], ...rows] = readRows(parse(files, path), sharedStrings);
    // A column with no name in the header holds nothing the set means.
    const columns = header
      .map((column, index) => ({ name: column.trim(), index }))
      .filter((column) => column.name !== '');
    if (new Set(columns.map((column) => column.name)).size !== columns.length) {
      throw new Error(`Sheet ${name} has a column named twice`);
    }
    sheets[name] = rows
      .filter((row) => row.some((cell) => cell !== ''))
      .map((row) =>
        Object.fromEntries(columns.map(({ name: column, index }) => [column, row[index] ?? ''])),
      );
  }
  return sheets;
}
