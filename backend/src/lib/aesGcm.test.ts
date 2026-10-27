import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { open, seal } from './aesGcm';

const key = () => randomBytes(32);
const plaintext = Buffer.from('private key bytes');

describe('seal / open', () => {
  it('round-trips bytes', () => {
    const k = key();
    expect(open(k, seal(k, plaintext))).toEqual(plaintext);
  });

  it('never outputs the plaintext, and seals the same bytes differently each time', () => {
    const k = key();
    const first = seal(k, plaintext);
    const second = seal(k, plaintext);

    expect(first.ciphertext.includes(plaintext)).toBe(false);
    expect(first.iv).not.toEqual(second.iv);
    expect(first.ciphertext).not.toEqual(second.ciphertext);
  });

  it('refuses a value sealed with another key', () => {
    expect(() => open(key(), seal(key(), plaintext))).toThrow();
  });

  it.each(['iv', 'tag', 'ciphertext'] as const)('refuses a value whose %s was modified', (part) => {
    const k = key();
    const sealed = seal(k, plaintext);
    sealed[part][0]! ^= 1;

    expect(() => open(k, sealed)).toThrow();
  });

  it('requires a 256-bit key', () => {
    expect(() => seal(randomBytes(16), plaintext)).toThrow(/32 bytes/);
    expect(() => open(randomBytes(16), seal(key(), plaintext))).toThrow(/32 bytes/);
  });
});
