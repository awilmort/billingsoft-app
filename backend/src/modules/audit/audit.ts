import type { ClientSession, Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { AuditEvent, type AuditAction } from './auditEvent.model';

export interface AuditEntry {
  /** Who acted: `user:<id>` or `apiClient:<id>` (lib/actor.ts). */
  actor: string;
  action: AuditAction;
  targetUserId?: Types.ObjectId;
  details?: Record<string, unknown>;
}

/**
 * Persists what the current tenant's user or API key did and writes it to the structured log. Pass
 * the transaction's `session` so the record commits, or aborts, with the change.
 */
export async function recordAudit(
  entry: AuditEntry,
  logger: Logger,
  session: ClientSession,
): Promise<void> {
  await AuditEvent.create([entry], { session });
  logger.info({ audit: entry.action, actor: entry.actor }, 'Organization action');
}
