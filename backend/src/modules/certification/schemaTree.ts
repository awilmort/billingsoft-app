import { DOMParser, type Element } from '@xmldom/xmldom';

/**
 * The element structure of one of DGII's XSDs (test/fixtures/dgii-xsd): which elements exist, in the
 * order the schema requires them, and which may repeat. DGII's schemas only nest anonymous
 * `complexType`s of `sequence`s, so that is all this reads; anything else is refused rather than
 * misread.
 */
export interface SchemaElement {
  name: string;
  /** `Infinity` for `unbounded`. */
  maxOccurs: number;
  /** In schema order; empty for an element that holds a value. */
  children: SchemaElement[];
}

const childElements = (parent: Element, localName: string): Element[] =>
  Array.from(parent.childNodes).filter(
    (child): child is Element => child.nodeType === 1 && (child as Element).localName === localName,
  );

function readElement(element: Element): SchemaElement {
  const name = element.getAttribute('name');
  if (!name || element.hasAttribute('ref')) {
    throw new Error('Unsupported schema: an element without a name or with a ref');
  }
  const maxOccurs = element.getAttribute('maxOccurs') ?? '1';
  const complexType = childElements(element, 'complexType')[0];
  return {
    name,
    maxOccurs: maxOccurs === 'unbounded' ? Infinity : Number(maxOccurs),
    children: complexType ? readSequence(complexType, name) : [],
  };
}

function readSequence(complexType: Element, owner: string): SchemaElement[] {
  const unsupported = Array.from(complexType.childNodes).find(
    (child) => child.nodeType === 1 && (child as Element).localName !== 'sequence',
  );
  const sequence = childElements(complexType, 'sequence')[0];
  if (unsupported || !sequence) {
    throw new Error(`Unsupported schema: ${owner} is not a plain sequence`);
  }
  const unsupportedParticle = Array.from(sequence.childNodes).find(
    (child) =>
      child.nodeType === 1 && !['element', 'any'].includes((child as Element).localName ?? ''),
  );
  if (unsupportedParticle) {
    throw new Error(
      `Unsupported schema: ${owner} has a ${(unsupportedParticle as Element).localName}`,
    );
  }
  // `xs:any` is where the signature goes: it is not an element a document's data fills.
  return childElements(sequence, 'element').map(readElement);
}

/** The document element of an XSD with its structure below it. */
export function readSchemaTree(xsd: string): SchemaElement {
  const schema = new DOMParser().parseFromString(
    xsd.replace(/^\uFEFF/, ''),
    'text/xml',
  ).documentElement;
  const root = schema && childElements(schema, 'element')[0];
  if (!root) throw new Error('Not an XSD with a root element');
  return readElement(root);
}
