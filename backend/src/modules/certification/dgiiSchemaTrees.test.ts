import { describe, expect, it } from 'vitest';
import { dgiiSchemaText } from '../../../test/dgiiXsd';
import { DGII_TREE_SCHEMAS, dgiiSchemaTree } from './dgiiSchemaTrees';
import { readSchemaTree } from './schemaTree';

describe('dgiiSchemaTree', () => {
  it.each(DGII_TREE_SCHEMAS)(
    'is the structure of DGII’s %s schema (run `npm run schemas:generate` when it is not)',
    (name) => {
      expect(dgiiSchemaTree(name)).toEqual(readSchemaTree(dgiiSchemaText(name)));
    },
  );
});
