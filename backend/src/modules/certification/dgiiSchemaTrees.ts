import { ECF_TYPES } from '@billingsoft/shared';
import trees from './dgiiSchemaTrees.json';
import type { SchemaElement } from './schemaTree';

/**
 * The structure of the DGII documents whose test data the certification wizard turns into XML: each
 * e-CF type, the type-32 summary and the commercial approval. Generated from DGII's XSDs
 * (`npm run schemas:generate`), because the API cannot read them at run time.
 */
export const DGII_TREE_SCHEMAS = [...ECF_TYPES, 'RFCE', 'ACECF'] as const;
export type DgiiTreeSchema = (typeof DGII_TREE_SCHEMAS)[number];

export const dgiiSchemaTree = (name: DgiiTreeSchema): SchemaElement => trees[name];
