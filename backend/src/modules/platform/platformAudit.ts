import type { ClientSession, Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { PlatformAuditEvent, type PlatformAuditAction } from './platformAuditEvent.model';

export interface PlatformAuditEntry {
  actorId: Types.ObjectId;
  action: PlatformAuditAction;
  organizationId?: Types.ObjectId;
  details?: Record<string, unknown>;
}

/**
 * Persists a platform action and writes it to the structured log. Pass the transaction's `session`
 * when the action is one, so the record commits — or aborts — with it.
 */
export async function recordPlatformAudit(
  entry: PlatformAuditEntry,
  logger: Logger,
  session?: ClientSession,
): Promise<void> {
  await PlatformAuditEvent.create([entry], { session });
  logger.info(
    {
      audit: entry.action,
      actorId: String(entry.actorId),
      ...(entry.organizationId && { organizationId: String(entry.organizationId) }),
    },
    'Platform action',
  );
}
