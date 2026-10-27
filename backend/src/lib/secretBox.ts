import { open, seal } from './aesGcm';

const VERSION = 'v1';

/** Encrypts small secrets for storage, so a database copy alone does not reveal them. */
export interface SecretBox {
  encrypt(plaintext: string): string;
  /** Throws when the value was tampered with or sealed with another key. */
  decrypt(sealed: string): string;
}

/**
 * AES-256-GCM with a random IV per value (lib/aesGcm.ts): authenticated, so a modified stored value
 * fails to decrypt instead of yielding a different secret. Stored as `v1.<iv>.<tag>.<ciphertext>`
 * (base64url), the version leaving room to change the scheme or rotate the key later.
 */
export function createSecretBox(keyBase64: string): SecretBox {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('SecretBox key must be 32 bytes');

  return {
    encrypt(plaintext) {
      const { iv, tag, ciphertext } = seal(key, Buffer.from(plaintext, 'utf8'));
      return [VERSION, ...[iv, tag, ciphertext].map((part) => part.toString('base64url'))].join(
        '.',
      );
    },

    decrypt(sealed) {
      const [version, iv, tag, ciphertext, ...rest] = sealed.split('.');
      if (version !== VERSION || !iv || !tag || ciphertext === undefined || rest.length > 0) {
        throw new Error('Not a sealed value');
      }
      return open(key, {
        iv: Buffer.from(iv, 'base64url'),
        tag: Buffer.from(tag, 'base64url'),
        ciphertext: Buffer.from(ciphertext, 'base64url'),
      }).toString('utf8');
    },
  };
}
