import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretBox } from './secretBox';

const key = () => randomBytes(32).toString('base64');

describe('createSecretBox', () => {
  it('round-trips a secret', () => {
    const box = createSecretBox(key());
    expect(box.decrypt(box.encrypt('JBSWY3DPEHPK3PXP'))).toBe('JBSWY3DPEHPK3PXP');
  });

  it('never stores the plaintext, and seals the same value differently each time', () => {
    const box = createSecretBox(key());
    const first = box.encrypt('JBSWY3DPEHPK3PXP');
    const second = box.encrypt('JBSWY3DPEHPK3PXP');

    expect(first).not.toContain('JBSWY3DPEHPK3PXP');
    expect(first).not.toBe(second);
    expect(first).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('refuses a value sealed with another key', () => {
    const sealed = createSecretBox(key()).encrypt('secret');
    expect(() => createSecretBox(key()).decrypt(sealed)).toThrow();
  });

  it('refuses a tampered value instead of returning something else', () => {
    const box = createSecretBox(key());
    const [version, iv, tag, ciphertext] = box.encrypt('secret').split('.') as [
      string,
      string,
      string,
      string,
    ];
    const flipped = Buffer.from(ciphertext, 'base64url');
    flipped[0]! ^= 1;

    expect(() =>
      box.decrypt([version, iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow();
  });

  it.each(['', 'secret', 'v2.a.b.c', 'v1.a.b', 'v1.a.b.c.d'])(
    'refuses the malformed %j',
    (sealed) => {
      expect(() => createSecretBox(key()).decrypt(sealed)).toThrow();
    },
  );

  it('requires a 256-bit key', () => {
    expect(() => createSecretBox(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
