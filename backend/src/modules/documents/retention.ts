import type { Query, Schema, UpdateQuery } from 'mongoose';

/**
 * Fiscal records BillingSoft must keep (BILLINGSOFT_ARCHITECTURE.md §3.8): 10 years is the working
 * default for every type until DGII confirms the general rule (§2.4); nothing shorter is built in.
 */
export const RETENTION_YEARS = 10;

/** The day a document issued on `issuedOn` (`YYYY-MM-DD`) may be discarded, at the earliest. */
export function retainUntil(issuedOn: string): Date {
  const [year, month, day] = issuedOn.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year + RETENTION_YEARS, month - 1, day));
}

/** An operation would delete or rewrite a retained record. */
export class RetentionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetentionError';
  }
}

const schemas = new WeakSet<Schema>();

/** Whether `schema` has `retainedPlugin` applied (checked by the model-registry test). */
export function isRetained(schema: Schema): boolean {
  return schemas.has(schema);
}

/** The top-level fields an update writes, whether through operators (`$set`, `$push`…) or not. */
function updatedFields(update: UpdateQuery<unknown>): string[] {
  return Object.entries(update).flatMap(([key, value]) =>
    key.startsWith('$')
      ? Object.keys(value as object).map((path) => path.split('.')[0]!)
      : [key.split('.')[0]!],
  );
}

export interface RetainedOptions {
  /** The lifecycle fields that may change after creation; everything else is fixed. */
  mutablePaths: readonly string[];
}

/**
 * Makes a model's records retained (implementation plan 4.3): never deleted or replaced through the
 * application, and changed only in `mutablePaths`. Every way Mongoose deletes, replaces or updates
 * is refused otherwise, so no service, job or mistake can lose one. Raw driver access, which these
 * hooks cannot see, is banned by a lint rule outside src/db. Retained models also have no TTL index
 * (the model-registry test checks it).
 */
export function retainedPlugin(schema: Schema, { mutablePaths }: RetainedOptions): void {
  schemas.add(schema);
  const mutable = new Set([...mutablePaths, 'updatedAt']);

  function refuseDeletion(this: { model?: { modelName: string } }) {
    throw new RetentionError(`${this.model?.modelName ?? 'A retained record'} is never deleted`);
  }
  schema.pre(
    ['deleteOne', 'deleteMany', 'findOneAndDelete'],
    { query: true, document: false },
    refuseDeletion,
  );
  schema.pre('deleteOne', { document: true, query: false }, function () {
    throw new RetentionError('A retained record is never deleted');
  });
  schema.pre(['replaceOne', 'findOneAndReplace'], function (this: Query<unknown, unknown>) {
    throw new RetentionError(`${this.model.modelName} records are never replaced`);
  });
  schema.pre('bulkWrite', function () {
    throw new RetentionError(`${this.modelName} records are written one by one, never in bulk`);
  });

  schema.pre(
    ['updateOne', 'updateMany', 'findOneAndUpdate'],
    function (this: Query<unknown, unknown>) {
      const fixed = updatedFields(this.getUpdate() ?? {}).filter((field) => !mutable.has(field));
      if (fixed.length > 0) {
        throw new RetentionError(`${this.model.modelName}: ${fixed.join(', ')} cannot change`);
      }
    },
  );
  schema.pre('save', function () {
    if (this.isNew) return;
    const fixed = this.modifiedPaths().filter((path) => !mutable.has(path.split('.')[0]!));
    if (fixed.length > 0) throw new RetentionError(`${fixed.join(', ')} cannot change`);
  });
}
