import { DOMImplementation, DOMParser, type Element } from '@xmldom/xmldom';
import { XML_DECLARATION, serializeElement } from '../dgii/xmlWriter';
import { elementBuilder } from '../ecf/ecfXml';
import type { SchemaElement } from './schemaTree';
import type { SheetRow } from './workbook';

/**
 * Turns one row of DGII's test data set into the XML of its schema. The set is the schema flattened
 * into columns: a column is an element's name, followed by one `[n]` for each repeating element
 * around it, outermost first (`NombreItem[2]` is line 2's name, `CodigoItem[2][1]` its first code).
 * DGII writes `#e` in a column it leaves empty, and an element with no value is left out, as in
 * every e-CF ("no deberá incluirse tags vacíos").
 *
 * The row is the document, exactly: nothing is computed, so what DGII's cases say is what is
 * signed. Anything the row says that the schema has no place for is refused, never dropped.
 */

const EMPTY = '#e';

/** A column of the set that is not part of any document. */
const NOT_XML = ['CasoPrueba'];

interface Leaf {
  element: SchemaElement;
  /** Where it is, from the root: `Encabezado/IdDoc/TipoeCF`. */
  path: string;
  /** The repeating elements around it, outermost first, itself included if it repeats. */
  repeating: SchemaElement[];
}

/**
 * Columns whose name is not the element's: the schema calls two elements `NumeroLinea` (a line's and
 * a discount's), and the set tells them apart. A column here reaches only that element, and no other
 * column does.
 */
const COLUMN_PATHS: Record<string, string> = {
  numerolineador: 'DescuentosORecargos/DescuentoORecargo/NumeroLinea',
};

function leavesOf(
  element: SchemaElement,
  parentPath = '',
  repeating: SchemaElement[] = [],
): Leaf[] {
  const path = parentPath ? `${parentPath}/${element.name}` : element.name;
  const around = element.maxOccurs > 1 ? [...repeating, element] : repeating;
  return element.children.length === 0
    ? [{ element, path, repeating: around }]
    : element.children.flatMap((child) => leavesOf(child, path, around));
}

/** `NombreItem[2]` → the name, and its indices. */
function splitColumn(column: string): { name: string; indices: number[] } {
  const [, name = column, indexes = ''] = /^(.*?)((?:\[\d+\])*)$/.exec(column)!;
  return { name, indices: [...indexes.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1])) };
}

/** What each leaf says, by the indices of its repeating elements (`2,1`; `` when it has none). */
type LeafValues = Map<SchemaElement, Map<string, string>>;

function readValues(schema: SchemaElement, row: SheetRow): LeafValues {
  const leaves = leavesOf(schema);
  const values: LeafValues = new Map();
  for (const [header, cell] of Object.entries(row)) {
    const value = cell.trim();
    if (value === '' || value === EMPTY || NOT_XML.includes(header)) continue;

    const { name, indices } = splitColumn(header);
    // DGII's spelling varies in case (`ENCF`, `MontosubRecargo`) from the schema's.
    const aliased = COLUMN_PATHS[name.toLowerCase()];
    const candidates = leaves.filter(
      (leaf) =>
        leaf.repeating.length === indices.length &&
        (aliased
          ? leaf.path.endsWith(aliased)
          : leaf.element.name.toLowerCase() === name.toLowerCase() &&
            !Object.values(COLUMN_PATHS).some((path) => leaf.path.endsWith(path))),
    );
    if (candidates.length !== 1) {
      throw new Error(
        `Column ${header} ${candidates.length === 0 ? 'has no place in the schema' : 'fits several places in the schema'}`,
      );
    }
    const leaf = candidates[0]!;
    indices.forEach((index, depth) => {
      const limit = leaf.repeating[depth]!.maxOccurs;
      if (index < 1 || index > limit) {
        throw new Error(`Column ${header}: ${leaf.repeating[depth]!.name} allows 1 to ${limit}`);
      }
    });
    const byIndices = values.get(leaf.element) ?? new Map<string, string>();
    byIndices.set(indices.join(','), value);
    values.set(leaf.element, byIndices);
  }
  return values;
}

/** The unsigned XML of `row` for the document `schema` describes. */
export function rowToXml(schema: SchemaElement, row: SheetRow): string {
  const values = readValues(schema, row);
  const document = new DOMImplementation().createDocument(null, schema.name, null);
  const { node, leaf } = elementBuilder(document);

  /** The highest index any value uses at `depth`: where a repeating element's instances stop. */
  const highestIndex = (depth: number) =>
    Math.max(
      0,
      ...[...values.values()].flatMap((byIndices) =>
        [...byIndices.keys()].map((key) => Number(key.split(',')[depth] ?? 0)),
      ),
    );

  function build(element: SchemaElement, indices: number[]): (Element | undefined)[] {
    if (element.maxOccurs > 1) {
      const last = highestIndex(indices.length);
      return Array.from({ length: last }, (_, index) => buildOne(element, [...indices, index + 1]));
    }
    return [buildOne(element, indices)];
  }

  function buildOne(element: SchemaElement, indices: number[]): Element | undefined {
    if (element.children.length === 0) {
      return leaf(element.name, values.get(element)?.get(indices.join(',')));
    }
    return node(element.name, ...element.children.flatMap((child) => build(child, indices)));
  }

  const root = document.documentElement!;
  for (const child of schema.children.flatMap((element) => build(element, []))) {
    if (child) root.appendChild(child);
  }
  return XML_DECLARATION + serializeElement(root);
}

/** Each value of `xml` with where it is (`Encabezado/IdDoc/TipoeCF=31`), to compare two documents. */
export function xmlLeafLines(xml: string): string[] {
  const lines: string[] = [];
  const walk = (element: Element, path: string) => {
    const children = Array.from(element.childNodes).filter(
      (child): child is Element => child.nodeType === 1,
    );
    if (children.length === 0) lines.push(`${path}=${element.textContent ?? ''}`);
    for (const child of children) walk(child, `${path}/${child.nodeName}`);
  };
  const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement!;
  walk(root, root.nodeName);
  return lines;
}
