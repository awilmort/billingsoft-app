import { mongo } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { hashPassword } from '../../lib/password';
import { recordPlatformAudit } from './platformAudit';
import { PlatformUser } from './platformUser.model';

/** The bootstrap has already run: an operator exists, so it never creates another. */
export class BootstrapDisabledError extends Error {
  constructor() {
    super('A platform operator already exists; the bootstrap is disabled.');
    this.name = 'BootstrapDisabledError';
  }
}

/** Whether the one-time bootstrap may still run: only while no operator exists at all. */
export async function bootstrapIsAvailable(): Promise<boolean> {
  return !(await PlatformUser.exists({}));
}

export interface FirstOperator {
  email: string;
  name: string;
  password: string;
}

/**
 * Creates the first platform operator (implementation plan 1.4) — there is no default credential,
 * and no other way to create one yet. Self-disabling: it refuses once any operator exists, and the
 * unique `isBootstrap` index makes even two simultaneous runs create at most one. Two-step
 * verification can be turned on afterwards, from the console.
 */
export async function bootstrapFirstOperator(
  operator: FirstOperator,
  logger: Logger,
): Promise<void> {
  if (!(await bootstrapIsAvailable())) throw new BootstrapDisabledError();

  try {
    const created = await PlatformUser.create({
      email: operator.email,
      name: operator.name,
      passwordHash: await hashPassword(operator.password),
      isBootstrap: true,
    });
    await recordPlatformAudit({ actorId: created._id, action: 'platform.bootstrap' }, logger);
  } catch (err) {
    if (err instanceof mongo.MongoServerError && err.code === 11000) {
      throw new BootstrapDisabledError();
    }
    throw err;
  }
}
