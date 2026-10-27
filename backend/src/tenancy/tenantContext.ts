import { AsyncLocalStorage } from 'node:async_hooks';
import type { Types } from 'mongoose';
import type { Logger } from '../lib/logger';

/**
 * Who the current unit of work acts for (BILLINGSOFT_ARCHITECTURE.md §5.1.1):
 *
 * - `tenant` — one Organization; every tenant-owned query is scoped to it.
 * - `platform` — BillingSoft itself, deliberately across Organizations (platform console, jobs that
 *   enumerate Organizations). Only `runAsPlatform` enters it, and every entry is logged.
 *
 * There is no third, "unscoped" state: without a context, tenant-owned models refuse to run.
 */
export type TenantContext =
  | { readonly kind: 'tenant'; readonly organizationId: Types.ObjectId }
  | { readonly kind: 'platform'; readonly reason: string; readonly actor: string };

const storage = new AsyncLocalStorage<TenantContext>();

/** The context of the current async call chain, or undefined outside of any. */
export function getTenantContext(): TenantContext | undefined {
  return storage.getStore();
}

/**
 * Runs `fn` in `context` and awaits its result there. Awaiting inside matters: Mongoose queries are
 * lazy, so `() => Model.find()` returns a query that only executes when awaited — which must still
 * happen within the context, not after `storage.run` has returned.
 */
function runIn<T>(context: TenantContext, fn: () => T | PromiseLike<T>): Promise<T> {
  return storage.run(context, async () => await fn());
}

/**
 * Runs `fn` scoped to one Organization. Established only by the authentication layer of each front
 * door (session, API key, peer document) or by a job processing one Organization — never from a
 * value in the request body, query or path.
 */
export function runWithTenant<T>(
  organizationId: Types.ObjectId,
  fn: () => T | PromiseLike<T>,
): Promise<T> {
  return runIn({ kind: 'tenant', organizationId }, fn);
}

export interface PlatformScope {
  /** Why cross-Organization access is needed, e.g. "list organizations for the polling job". */
  reason: string;
  /** Who asked: a platform operator's id, or `system:<job name>`. */
  actor: string;
  logger: Logger;
}

/**
 * Runs `fn` with access across every Organization — the only way to get it. The entry is written to
 * the structured log (operator actions are additionally persisted by the platform layer, plan 1.4).
 */
export function runAsPlatform<T>(
  { reason, actor, logger }: PlatformScope,
  fn: () => T | PromiseLike<T>,
): Promise<T> {
  logger.info({ audit: 'platform_mode', actor, reason }, 'Entering platform mode');
  return runIn({ kind: 'platform', reason, actor }, fn);
}

/**
 * A background job's "which Organizations have work due?" lookup: `find` runs across every
 * Organization, as `runAsPlatform` does, but its entry is logged at debug level, since jobs ask every
 * few seconds and almost always find nothing. When it does find Organizations, the access is logged
 * at info level, with how many: the audit trail records every time the lookup mattered.
 */
export async function findOrganizationsWithWork(
  { reason, actor, logger }: PlatformScope,
  find: () => PromiseLike<Types.ObjectId[]>,
): Promise<Types.ObjectId[]> {
  logger.debug({ audit: 'platform_mode', actor, reason }, 'Entering platform mode');
  const organizationIds = await runIn({ kind: 'platform', reason, actor }, find);
  if (organizationIds.length > 0) {
    logger.info(
      { audit: 'platform_mode', actor, reason, organizations: organizationIds.length },
      'Platform-mode lookup found Organizations with work',
    );
  }
  return organizationIds;
}

/**
 * The current tenant context's Organization, for services that act for exactly one Organization and
 * take it from nowhere else (certificate custody, DGII sessions). Throws in platform mode or without
 * a context: `operation` names what was refused.
 */
export function currentOrganizationId(operation: string): Types.ObjectId {
  const context = storage.getStore();
  if (context?.kind !== 'tenant') {
    throw new TenantIsolationError(`${operation} runs only in one Organization's tenant context`);
  }
  return context.organizationId;
}

/** A tenant-owned model was used with no context at all — a bug, never a fallback to "everything". */
export class MissingTenantContextError extends Error {
  constructor(operation: string) {
    super(`${operation} ran without a tenant context; wrap it in runWithTenant or runAsPlatform`);
    this.name = 'MissingTenantContextError';
  }
}

/** An operation that cannot be scoped to one Organization was attempted in tenant context. */
export class TenantIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantIsolationError';
  }
}
