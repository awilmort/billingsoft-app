import { describe, expect, it } from 'vitest';
import { singleSearchParam } from './search-params';

describe('singleSearchParam', () => {
  it('returns the value of a single parameter', async () => {
    expect(await singleSearchParam(Promise.resolve({ token: 'abc' }), 'token')).toBe('abc');
  });

  it('returns an empty string when the parameter is absent or repeated', async () => {
    expect(await singleSearchParam(Promise.resolve({}), 'token')).toBe('');
    expect(await singleSearchParam(Promise.resolve({ token: ['a', 'b'] }), 'token')).toBe('');
  });
});
