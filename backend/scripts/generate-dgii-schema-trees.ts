// Writes src/modules/certification/dgiiSchemaTrees.json: the element structure of DGII's XSDs
// (test/fixtures/dgii-xsd) that the API needs at run time to turn DGII's flattened test data into
// XML. The API cannot read the XSD files (it is bundled, and the fixtures are not part of it), so
// the structure is kept next to the code; dgiiSchemaTrees.test.ts fails when it falls behind the
// schemas. Run it after DGII publishes new schemas:
//
//   npm run schemas:generate
import { writeFileSync } from 'node:fs';
import { DGII_TREE_SCHEMAS } from '../src/modules/certification/dgiiSchemaTrees';
import { readSchemaTree } from '../src/modules/certification/schemaTree';
import { dgiiSchemaText } from '../test/dgiiXsd';

const trees = Object.fromEntries(
  DGII_TREE_SCHEMAS.map((name) => [name, readSchemaTree(dgiiSchemaText(name))]),
);
const path = new URL('../src/modules/certification/dgiiSchemaTrees.json', import.meta.url);
writeFileSync(
  path,
  JSON.stringify(trees, (_key, value: unknown) => {
    // JSON cannot say "unbounded": a schema that uses it needs the format widened first.
    if (value === Infinity) throw new Error('A schema has an unbounded element');
    return value;
  }),
);
console.log(`Wrote ${path.pathname}`);
