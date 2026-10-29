import { describe, expect, it } from 'vitest';
import { dgiiSchemaText } from '../../../test/dgiiXsd';
import { readSchemaTree, type SchemaElement } from './schemaTree';

/** The element at `path` below `tree`, e.g. `Encabezado/IdDoc`. */
function at(tree: SchemaElement, path: string): SchemaElement {
  return path.split('/').reduce((element, name) => {
    const child = element.children.find((candidate) => candidate.name === name);
    if (!child) throw new Error(`No ${name} in ${element.name}`);
    return child;
  }, tree);
}

/** The byte-order mark some of DGII's schemas start with. */
const BOM = String.fromCharCode(0xfeff);

const xsd = (body: string) =>
  `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">${body}</xs:schema>`;

describe('readSchemaTree, on DGII’s e-CF 31 schema', () => {
  const tree = readSchemaTree(dgiiSchemaText('31'));

  it('starts at the document element, with its sections in the schema’s order', () => {
    expect(tree.name).toBe('ECF');
    expect(tree.children.map((child) => child.name)).toEqual([
      'Encabezado',
      'DetallesItems',
      'Subtotales',
      'DescuentosORecargos',
      'Paginacion',
      'InformacionReferencia',
      'FechaHoraFirma',
    ]);
  });

  it('keeps the order of the elements within a section', () => {
    expect(
      at(tree, 'Encabezado/IdDoc')
        .children.map((child) => child.name)
        .slice(0, 4),
    ).toEqual(['TipoeCF', 'eNCF', 'FechaVencimientoSecuencia', 'IndicadorEnvioDiferido']);
  });

  it('knows which elements repeat, and how many times at most', () => {
    expect(at(tree, 'DetallesItems/Item').maxOccurs).toBe(1000);
    expect(at(tree, 'Encabezado/IdDoc/TablaFormasPago/FormaDePago').maxOccurs).toBe(7);
    expect(at(tree, 'Encabezado/IdDoc/TablaFormasPago').maxOccurs).toBe(1);
  });

  it('gives an element that holds a value no children', () => {
    expect(at(tree, 'Encabezado/IdDoc/eNCF').children).toEqual([]);
  });

  it('leaves out the signature’s place (xs:any), which no data fills', () => {
    expect(tree.children.at(-1)!.name).toBe('FechaHoraFirma');
  });
});

describe('readSchemaTree, on anything else', () => {
  it('reads unbounded as no limit, and a leading byte-order mark', () => {
    const tree = readSchemaTree(
      `${BOM}${xsd(
        `<xs:element name="Root"><xs:complexType><xs:sequence>
           <xs:element name="Row" maxOccurs="unbounded" type="xs:string"/>
         </xs:sequence></xs:complexType></xs:element>`,
      )}`,
    );

    expect(tree).toEqual({
      name: 'Root',
      maxOccurs: 1,
      children: [{ name: 'Row', maxOccurs: Infinity, children: [] }],
    });
  });

  it.each([
    [
      'a choice',
      `<xs:element name="Root"><xs:complexType><xs:sequence><xs:choice>
         <xs:element name="A" type="xs:string"/></xs:choice></xs:sequence></xs:complexType></xs:element>`,
      'Root has a choice',
    ],
    [
      'a type that is not a plain sequence',
      `<xs:element name="Root"><xs:complexType><xs:all>
         <xs:element name="A" type="xs:string"/></xs:all></xs:complexType></xs:element>`,
      'Root is not a plain sequence',
    ],
    [
      'a reference to another element',
      `<xs:element name="Root"><xs:complexType><xs:sequence>
         <xs:element ref="Other"/></xs:sequence></xs:complexType></xs:element>`,
      'an element without a name or with a ref',
    ],
  ])('refuses %s instead of misreading it', (_case, body, message) => {
    expect(() => readSchemaTree(xsd(body))).toThrow(message);
  });

  it('refuses a document with no root element', () => {
    expect(() => readSchemaTree(xsd(''))).toThrow('root element');
  });
});
