import { Error as MongooseError, Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { Session } from './session.model';

const base = {
  tokenHash: 'a'.repeat(64),
  idleExpiresAt: new Date('2026-10-07'),
  absoluteExpiresAt: new Date('2026-10-07'),
};

/**
 * The paths validation reports as invalid, or [] when the session is valid. Through `validate()`,
 * as `save()` does: `validateSync()` skips the schema's validate hook.
 */
async function invalidPaths(fields: object): Promise<string[]> {
  try {
    await new Session({ ...base, ...fields }).validate();
    return [];
  } catch (err) {
    if (!(err instanceof MongooseError.ValidationError)) throw err;
    return Object.keys(err.errors).sort();
  }
}

describe('Session', () => {
  it('binds a tenant session to a user, never an operator', async () => {
    expect(await invalidPaths({ surface: 'tenant', userId: new Types.ObjectId() })).toEqual([]);
    expect(await invalidPaths({ surface: 'tenant' })).toEqual(['userId']);
    expect(
      await invalidPaths({
        surface: 'tenant',
        userId: new Types.ObjectId(),
        platformUserId: new Types.ObjectId(),
      }),
    ).toEqual(['platformUserId']);
  });

  it('binds a platform session to an operator, never a user or an Organization', async () => {
    expect(
      await invalidPaths({ surface: 'platform', platformUserId: new Types.ObjectId() }),
    ).toEqual([]);
    expect(await invalidPaths({ surface: 'platform' })).toEqual(['platformUserId']);
    expect(
      await invalidPaths({
        surface: 'platform',
        platformUserId: new Types.ObjectId(),
        userId: new Types.ObjectId(),
        activeOrganizationId: new Types.ObjectId(),
      }),
    ).toEqual(['activeOrganizationId', 'userId']);
  });

  it('knows only the two surfaces', async () => {
    expect(await invalidPaths({ surface: 'marketing', userId: new Types.ObjectId() })).toEqual([
      'surface',
    ]);
  });
});
