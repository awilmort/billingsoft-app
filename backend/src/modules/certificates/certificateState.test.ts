import { describe, expect, it } from 'vitest';
import { certificateState } from './certificateState';

const certificate = {
  validFrom: new Date('2026-01-01T00:00:00Z'),
  validTo: new Date('2026-12-31T23:59:59Z'),
};

describe('certificateState', () => {
  it.each([
    ['2025-12-31T23:59:59.999Z', 'not_yet_valid'],
    ['2026-01-01T00:00:00Z', 'valid'],
    ['2026-12-01T23:59:58.999Z', 'valid'],
    // 30 days before it expires, to the millisecond.
    ['2026-12-01T23:59:59Z', 'expiring'],
    ['2026-12-31T23:59:59Z', 'expiring'],
    ['2026-12-31T23:59:59.001Z', 'expired'],
  ])('at %s is %s', (at, state) => {
    expect(certificateState(certificate, new Date(at))).toBe(state);
  });
});
