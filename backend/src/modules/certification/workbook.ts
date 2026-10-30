import { strFromU8, unzipSync } from 'fflate';
import { SaxesParser, type SaxesTagNS } from 'saxes';

/**
 * Reads the sheets of an `.xlsx` as DGII hands out its test data set: the first row names the
 * columns, every other row is a record, and a cell holds the text it shows. Only what that needs is
 * read (shared and inline strings, numbers): no formulas, styles or dates. The XML is read as a
 * stream, keeping only the cells that hold something: DGII's data set is 5,215 columns wide, nearly
 * all of them empty, and building a tree of them takes hundreds of megabytes.
 */

export type SheetRow = Record<string, string>;

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const isMain = (tag: SaxesTagNS) => tag.uri === MAIN_NS;

/** Streams the XML in `files[path]` through `handlers`, which see its elements in document order. */
function scan(
  files: Record<string, Uint8Array>,
  path: string,
  handlers: {
    open?: (tag: SaxesTagNS) => void;
    text?: (text: string) => void;
    close?: (tag: SaxesTagNS) => void;
  },
) {
  const file = files[path];
  if (!file) throw new Error(`Not a workbook: ${path} is missing`);
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', (tag) => handlers.open?.(tag));
  parser.on('text', (text) => handlers.text?.(text));
  parser.on('closetag', (tag) => handlers.close?.(tag));
  parser.write(strFromU8(file)).close();
}

/** The text of each string item (`si`) of the shared strings: its `t` runs, rich or not. */
function readSharedStrings(files: Record<string, Uint8Array>): string[] {
  if (!files['xl/sharedStrings.xml']) return [];
  const strings: string[] = [];
  let inRun = false;
  scan(files, 'xl/sharedStrings.xml', {
    open: (tag) => {
      if (!isMain(tag)) return;
      if (tag.local === 'si') strings.push('');
      inRun = tag.local === 't';
    },
    text: (text) => {
      if (inRun) strings[strings.length - 1] += text;
    },
    close: (tag) => {
      if (tag.local === 't') inRun = false;
    },
  });
  return strings;
}

/** `A` → 0, `B` → 1, … `AA` → 26. */
function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0];
  if (!letters) throw new Error(`Not a cell reference: ${reference}`);
  return [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function readRows(files: Record<string, Uint8Array>, path: string, sharedStrings: string[]) {
  const rows: string[][] = [];
  let cell: { column: number; type: string; text: string } | undefined;
  let reading: 'value' | 'inline' | undefined;
  scan(files, path, {
    open: (tag) => {
      if (!isMain(tag)) return;
      if (tag.local === 'row') rows.push([]);
      else if (tag.local === 'c') {
        cell = {
          column: columnIndex(tag.attributes['r']?.value ?? ''),
          type: tag.attributes['t']?.value ?? '',
          text: '',
        };
      } else if (cell && tag.local === 'v') reading = 'value';
      else if (cell && tag.local === 't') reading = 'inline';
    },
    text: (text) => {
      if (cell && reading) cell.text += text;
    },
    close: (tag) => {
      if (!isMain(tag)) return;
      if (tag.local === 'v' || tag.local === 't') reading = undefined;
      if (tag.local !== 'c' || !cell) return;
      // A cell that holds nothing is not kept: the row is padded to its last one that does.
      const text = cell.type === 's' ? sharedStrings[Number(cell.text)] : cell.text;
      if (text) rows[rows.length - 1]![cell.column] = text;
      cell = undefined;
    },
  });
  return rows.map((row) => Array.from(row, (text) => text ?? ''));
}

/** Each sheet of the workbook by name, as records keyed by the header row (trimmed). */
export function readWorkbook(xlsx: Uint8Array): Record<string, SheetRow[]> {
  const files = unzipSync(xlsx);
  const sharedStrings = readSharedStrings(files);
  const targets = new Map<string, string>();
  scan(files, 'xl/_rels/workbook.xml.rels', {
    open: (tag) => {
      const id = tag.attributes['Id']?.value;
      const target = tag.attributes['Target']?.value;
      if (tag.local === 'Relationship' && id && target) {
        targets.set(id, target.replace(/^\/?(xl\/)?/, 'xl/'));
      }
    },
  });
  const sheetRefs: { name: string; relationship?: string }[] = [];
  scan(files, 'xl/workbook.xml', {
    open: (tag) => {
      if (!isMain(tag) || tag.local !== 'sheet') return;
      const relationship = Object.values(tag.attributes).find(
        ({ local, uri }) => local === 'id' && uri === REL_NS,
      );
      sheetRefs.push({
        name: tag.attributes['name']?.value ?? '',
        relationship: relationship?.value,
      });
    },
  });

  const sheets: Record<string, SheetRow[]> = {};
  for (const { name, relationship } of sheetRefs) {
    const path = relationship ? targets.get(relationship) : undefined;
    if (!path) throw new Error(`Sheet ${name} has no worksheet`);
    const [header = [], ...rows] = readRows(files, path, sharedStrings);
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
