import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { User } from './user.model';

useTestDatabase();

describe('User', () => {
  it('stores emails normalized, so one address is one identity', async () => {
    const user = await User.create({ email: '  Ana@Example.COM ', name: 'Ana' });
    expect(user.email).toBe('ana@example.com');

    await expect(User.create({ email: 'ana@example.com', name: 'Otra Ana' })).rejects.toThrow(
      /duplicate key/,
    );
  });
});
