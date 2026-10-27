import type { ClientSession, Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { AuditEvent, type AuditAction } from './auditEvent.model';

export interface AuditEntry {
  userId: Types.ObjectId;
  action: AuditAction;
  targetUserId?: Types.ObjectId;
  details?: Record<string, unknown>;
}

/**
 * Persists what the current tenant's user did and writes it to the structured log. Pass the
 * transaction's `session` so the record commits, or aborts, with the change.
 */
export async function recordAudit(
  { userId, ...entry }: AuditEntry,
  logger: Logger,
  session: ClientSession,
): Promise<void> {
  await AuditEvent.create([{ ...entry, actor: `user:${String(userId)}` }], { session });
  logger.info({ audit: entry.action, userId: String(userId) }, 'Organization action');
}
