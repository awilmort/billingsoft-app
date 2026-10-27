import type { Element, Node } from '@xmldom/xmldom';

/**
 * Writes XML the way DGII requires it ("Descripción Técnica Servicios Emisores Electrónicos",
 * DGII 2026: "Restricciones de Contenido y/o Caracteres en los XML"). Used for every document
 * BillingSoft sends DGII: e-CF generation and the signer's output share it.
 */

/**
 * DGII's escaping table: these characters must never appear literally in content. `©`, `€` and
 * `®` get numeric references, the forms in DGII's table that are valid XML (`&copy;` and its
 * kind are HTML entities, unknown to an XML parser). A carriage return is written `&#13;` because
 * a parser would otherwise read it as a line feed, changing the signed content.
 */
const TEXT_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
  '©': '&#169;',
  '€': '&#8364;',
  '®': '&#174;',
  '\r': '&#13;',
};

/** Attribute values additionally keep their tabs and line breaks, which parsers turn into spaces. */
const ATTRIBUTE_ESCAPES: Record<string, string> = {
  ...TEXT_ESCAPES,
  '\t': '&#9;',
  '\n': '&#10;',
};

export const escapeText = (value: string) =>
  value.replace(/[&<>"'©€®\r]/g, (c) => TEXT_ESCAPES[c]!);

const escapeAttribute = (value: string) =>
  value.replace(/[&<>"'©€®\r\t\n]/g, (c) => ATTRIBUTE_ESCAPES[c]!);

export const XML_DECLARATION = '<?xml version="1.0" encoding="utf-8"?>';

/**
 * Serializes an element and its content: attributes in document order, text escaped per DGII's
 * table, and always a start and an end tag (never `<a/>`). Comments and processing instructions
 * are dropped: no DGII document has them, and the signature does not cover them.
 */
export function serializeElement(element: Element): string {
  const attributes = Array.from(element.attributes)
    .map((attribute) => ` ${attribute.name}="${escapeAttribute(attribute.value)}"`)
    .join('');
  const content = Array.from(element.childNodes).map(serializeContent).join('');
  return `<${element.tagName}${attributes}>${content}</${element.tagName}>`;
}

function serializeContent(node: Node): string {
  switch (node.nodeType) {
    case node.ELEMENT_NODE:
      return serializeElement(node as Element);
    case node.TEXT_NODE:
    case node.CDATA_SECTION_NODE:
      return escapeText(node.nodeValue ?? '');
    default:
      return '';
  }
}
