import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;

/** What AES-256-GCM produced: with the key, everything needed to decrypt it again. */
export interface Sealed {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new Error(`AES-256-GCM key must be ${KEY_BYTES} bytes`);
}

/**
 * Encrypts under `key` with a random IV per call. Authenticated: a modified value, or one sealed
 * with another key, fails to open instead of yielding different plaintext.
 */
export function seal(key: Buffer, plaintext: Buffer): Sealed {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

/** Decrypts what `seal` produced. Throws when it was tampered with or sealed with another key. */
export function open(key: Buffer, { iv, tag, ciphertext }: Sealed): Buffer {
  assertKey(key);
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
