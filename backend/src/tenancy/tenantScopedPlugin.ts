import { Schema, Types, type PipelineStage, type Query } from 'mongoose';
import { getTenantContext, MissingTenantContextError, TenantIsolationError } from './tenantContext';

/**
 * Query operations whose filter gets `{ organizationId }` in tenant context. Together with the hooks
 * below this covers every way a model reads or writes (find*, count, distinct, update*, delete*,
 * replace*, aggregate, save/create/insertOne, insertMany, bulkWrite).
 */
const FILTERED_QUERY_OPERATIONS = [
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
] as const;

/** Operations whose replacement document overwrites the whole stored one, organizationId included. */
const REPLACE_OPERATIONS = ['findOneAndReplace', 'replaceOne'] as const;

/**
 * Aggregation stages that read or write another collection, which the `$match` this plugin prepends
 * cannot scope. Refused in tenant context; cross-collection reads go through reviewed helpers.
 */
const CROSS_COLLECTION_STAGES = ['$lookup', '$graphLookup', '$unionWith', '$out', '$merge'];

const tenantScopedSchemas = new WeakSet<Schema>();

/**
 * The field `tenantScopedPlugin` adds. Declare it on a tenant model's type, since TypeScript cannot
 * see what a plugin adds at runtime: `model<InferSchemaType<typeof schema> & TenantOwned>(...)`.
 */
export interface TenantOwned {
  organizationId: Types.ObjectId;
}

/** Whether `schema` has `tenantScopedPlugin` applied (checked by the model-registry test). */
export function isTenantScoped(schema: Schema): boolean {
  return tenantScopedSchemas.has(schema);
}

/**
 * The Organization `operation` must be scoped to, or null in platform mode. Throws without a
 * context: a missing context is a bug, never permission to touch every Organization.
 */
function scopeFor(operation: string): Types.ObjectId | null {
  const context = getTenantContext();
  if (!context) throw new MissingTenantContextError(operation);
  return context.kind === 'tenant' ? context.organizationId : null;
}

/** Whether a stored or submitted `organizationId` (an ObjectId, or its hex string) is `id`. */
function sameId(value: unknown, id: Types.ObjectId): boolean {
  if (value instanceof Types.ObjectId) return value.equals(id);
  return typeof value === 'string' && value === id.toHexString();
}

/**
 * Gives a document being created the context's Organization, refusing one that names another. In
 * platform mode the document must carry its `organizationId` explicitly (schema validation).
 */
function stampNewDocument(doc: { organizationId?: unknown }, scope: Types.ObjectId): void {
  if (doc.organizationId === undefined || doc.organizationId === null) {
    doc.organizationId = scope;
  } else if (!sameId(doc.organizationId, scope)) {
    throw new TenantIsolationError('Refusing to write a document for another Organization');
  }
}

function assertSingleCollectionPipeline(pipeline: readonly PipelineStage[]): void {
  for (const stage of pipeline) {
    const [operator] = Object.keys(stage);
    if (operator && CROSS_COLLECTION_STAGES.includes(operator)) {
      throw new TenantIsolationError(`${operator} cannot be scoped to one Organization`);
    }
    if ('$facet' in stage) {
      for (const subPipeline of Object.values(stage.$facet)) {
        assertSingleCollectionPipeline(subPipeline);
      }
    }
  }
}

/**
 * Makes a schema tenant-owned (BILLINGSOFT_ARCHITECTURE.md §5.1.1): adds a required, indexed,
 * immutable `organizationId`, scopes every operation to the current tenant context, and fails
 * closed — no context throws `MissingTenantContextError`. Only `runAsPlatform` sees across
 * Organizations. Every unique index on the schema must include `organizationId` (the model-registry
 * test enforces it).
 *
 * Not covered, so not allowed on tenant models: raw driver access through `Model.collection` (a
 * lint rule bans it outside src/db).
 */
export function tenantScopedPlugin(schema: Schema): void {
  tenantScopedSchemas.add(schema);

  schema.add({
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      immutable: true,
      index: true,
    },
  });

  schema.pre(
    FILTERED_QUERY_OPERATIONS as unknown as 'find'[],
    function (this: Query<unknown, unknown>) {
      const scope = scopeFor(`${this.model.modelName} query`);
      if (scope === null) return;

      // ANDed, not merged: `where` would overwrite a caller's own `organizationId` condition, turning
      // a query for another Organization into a query for this one instead of an empty result.
      this.and([{ organizationId: scope }]);
    },
  );

  schema.pre(
    REPLACE_OPERATIONS as unknown as 'replaceOne'[],
    function (this: Query<unknown, unknown>) {
      const scope = scopeFor(`${this.model.modelName} replace`);
      if (scope === null) return;

      stampNewDocument(this.getUpdate() as { organizationId?: unknown }, scope);
    },
  );

  schema.pre('estimatedDocumentCount', function (this: Query<unknown, unknown>) {
    if (scopeFor(`${this.model.modelName}.estimatedDocumentCount`) !== null) {
      throw new TenantIsolationError(
        'estimatedDocumentCount counts every Organization; use countDocuments',
      );
    }
  });

  schema.pre('aggregate', function () {
    const scope = scopeFor(`${this.model().modelName}.aggregate`);
    if (scope === null) return;

    assertSingleCollectionPipeline(this.pipeline());
    this.pipeline().unshift({ $match: { organizationId: scope } });
  });

  // `validate` runs before `save` (and so before create/insertOne): stamping here lets the required
  // check pass. `save` repeats it for saves that skip validation.
  function guardDocument(this: { isNew: boolean; organizationId?: unknown; constructor: unknown }) {
    const modelName = (this.constructor as { modelName?: string }).modelName ?? 'document';
    const scope = scopeFor(`${modelName}.save`);
    if (scope === null) return;

    if (this.isNew) {
      stampNewDocument(this, scope);
    } else if (!sameId(this.organizationId, scope)) {
      throw new TenantIsolationError('Refusing to save a document of another Organization');
    }
  }
  schema.pre('validate', guardDocument);
  schema.pre('save', guardDocument);

  schema.pre('insertMany', function (docs: unknown) {
    const scope = scopeFor(`${this.modelName}.insertMany`);
    if (scope === null) return;

    for (const doc of Array.isArray(docs) ? docs : [docs]) {
      stampNewDocument(doc as { organizationId?: unknown }, scope);
    }
  });

  schema.pre('bulkWrite', function () {
    if (scopeFor(`${this.modelName}.bulkWrite`) !== null) {
      throw new TenantIsolationError('bulkWrite cannot be scoped to one Organization');
    }
  });
}
