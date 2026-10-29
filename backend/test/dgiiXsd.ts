import { readFileSync } from 'node:fs';
import { ECF_TYPES, type EcfType } from '@billingsoft/shared';
import { validateXML } from 'xmllint-wasm';

/**
 * DGII's schemas in test/fixtures/dgii-xsd: an e-CF type, the type-32 summary, a cancellation, an
 * acknowledgment of receipt or a commercial approval.
 */
export type DgiiSchema = EcfType | 'RFCE' | 'ANECF' | 'ARECF' | 'ACECF';

const SCHEMA_FILES = {
  ...(Object.fromEntries(ECF_TYPES.map((type) => [type, `e-CF ${type} v.1.0.xsd`])) as Record<
    EcfType,
    string
  >),
  RFCE: 'RFCE 32 v.1.0.xsd',
  ANECF: 'ANECF v.1.0.xsd',
  ARECF: 'ARECF v1.0.xsd',
  ACECF: 'ACECF v.1.0.xsd',
} satisfies Record<DgiiSchema, string>;

/**
 * Defects in DGII's published schemas that stop a strict validator (libxml2) from compiling them:
 *
 * - e-CF 31 declares one type with a stray leading space (`name=" IndicadorServicioTodoIncluidoType"`);
 *   the other e-CF schemas that have it declare it correctly.
 * - RFCE 32 writes non-capturing groups, `(?:…)`, in four patterns, and ACECF in its date's: .NET
 *   regular-expression syntax, not XML Schema's. A plain group matches exactly the same values.
 *
 * The fixtures stay byte for byte as published; these are corrected in memory, and the helper fails
 * once a defect is no longer there (DGII fixed the file: re-check it).
 */
const PUBLISHED_DEFECTS: Partial<Record<DgiiSchema, [defect: string, correction: string]>> = {
  '31': ['name=" IndicadorServicioTodoIncluidoType"', 'name="IndicadorServicioTodoIncluidoType"'],
  RFCE: ['(?:', '('],
  ACECF: ['(?:', '('],
};

/** DGII's official schema `type` (test/fixtures/dgii-xsd), with only its known defects fixed. */
function schema(type: DgiiSchema) {
  const fileName = SCHEMA_FILES[type];
  let contents = readFileSync(new URL(`fixtures/dgii-xsd/${fileName}`, import.meta.url), 'utf8');
  const defect = PUBLISHED_DEFECTS[type];
  if (defect) {
    if (!contents.includes(defect[0])) {
      throw new Error(`${fileName} no longer has its known defect: re-check PUBLISHED_DEFECTS`);
    }
    contents = contents.replaceAll(...defect);
  }
  // Read as text, a schema's BOM (the e-CF schemas but 31's, and ANECF's, have one) becomes a
  // character xmllint would reject.
  return { fileName, contents: contents.replace(/^\uFEFF/, '') };
}

/** The text of DGII's schema `type`, as `dgiiXsdErrors` validates against. */
export const dgiiSchemaText = (type: DgiiSchema) => schema(type).contents;

/** What every schema's mandatory last element (`<xs:any processContents="skip"/>`) stands for. */
const SIGNATURE_PLACEHOLDER = '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"></Signature>';

/**
 * The errors validating `xml` against DGII's official XSD for `type`, with libxml2 (xmllint);
 * none when it is valid. DGII's schema requires one element after `FechaHoraFirma`, the
 * signature, so an unsigned document is validated with an empty placeholder in its place, which
 * the schema does not inspect. A signed one is validated as it is.
 */
export async function dgiiXsdErrors(
  type: DgiiSchema,
  xml: string,
  { signed = false } = {},
): Promise<string[]> {
  const document = signed
    ? xml
    : xml.replace(/<\/(ECF|RFCE|ANECF|ARECF|ACECF)>$/, `${SIGNATURE_PLACEHOLDER}</$1>`);
  const result = await validateXML({
    xml: { fileName: 'document.xml', contents: document },
    schema: schema(type),
  });
  return result.errors.map((error) => error.message);
}
