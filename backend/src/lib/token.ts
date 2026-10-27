import { createHash, randomBytes } from 'node:crypto';

/** A 256-bit random secret, URL-safe: session tokens, emailed links, API keys. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * How a high-entropy token is stored and looked up. A plain SHA-256 is enough for 256 random bits
 * (unguessable either way); slow password hashing is for low-entropy secrets people choose.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
