import { describe, expect, it } from 'vitest';
import { containsPattern } from './search';

describe('containsPattern', () => {
  it('matches the text anywhere, in any case', () => {
    expect(containsPattern('hotel').test('Gran HOTEL Ejemplo')).toBe(true);
    expect(containsPattern('e3100').test('E310000000001')).toBe(true);
    expect(containsPattern('posada').test('Hotel Ejemplo')).toBe(false);
  });

  it('takes regular-expression characters literally', () => {
    expect(containsPattern('S.A.').test('Hotel Ejemplo, S.A.')).toBe(true);
    expect(containsPattern('S.A.').test('Hotel Ejemplo, SXAX')).toBe(false);
    expect(containsPattern('.*').test('Hotel')).toBe(false);
    expect(containsPattern('(a+)+$').test('(a+)+$ al final')).toBe(true);
  });
});
