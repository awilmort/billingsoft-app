import { open, seal, type Sealed } from '../../lib/aesGcm';
import type { DataKeyProvider, EncryptionContext } from './dataKeys';

/**
 * Bytes under envelope encryption (BILLINGSOFT_ARCHITECTURE.md §4.4): encrypted with their own data
 * key, stored next to that data key wrapped by the KMS master key. A copy of the database alone
 * opens nothing; opening it takes a KMS call, under the same encryption context.
 */
export interface Envelope extends Sealed {
  masterKeyId: string;
  wrappedDataKey: Buffer;
}

/** Encrypts `plaintext` under a fresh data key bound to `context`. */
export async function sealEnvelope(
  dataKeys: DataKeyProvider,
  plaintext: Buffer,
  context: EncryptionContext,
): Promise<Envelope> {
  const dataKey = await dataKeys.generate(context);
  try {
    return {
      ...seal(dataKey.plaintext, plaintext),
      masterKeyId: dataKey.masterKeyId,
      wrappedDataKey: dataKey.wrapped,
    };
  } finally {
    dataKey.plaintext.fill(0);
  }
}

/**
 * The plaintext of `envelope`: decrypted key material, so the caller zeroes it once used. Throws
 * when the context differs from the one it was sealed with, or anything was tampered with.
 */
export async function openEnvelope(
  dataKeys: DataKeyProvider,
  envelope: Envelope,
  context: EncryptionContext,
): Promise<Buffer> {
  const dataKey = await dataKeys.unwrap(envelope.wrappedDataKey, envelope.masterKeyId, context);
  try {
    return open(dataKey, envelope);
  } finally {
    dataKey.fill(0);
  }
}
