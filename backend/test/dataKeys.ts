import { createHash, randomBytes } from 'node:crypto';
import { open, seal } from '../src/lib/aesGcm';
import type {
  DataKey,
  DataKeyProvider,
  EncryptionContext,
} from '../src/modules/certificates/dataKeys';

const MASTER_KEY_ID = 'arn:aws:kms:us-east-1:000000000000:key/local-test-key';

/** Context bound into a wrapped key, independent of property order (as KMS treats it). */
function contextDigest(context: EncryptionContext): Buffer {
  const canonical = JSON.stringify(Object.entries(context).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(canonical).digest();
}

/**
 * Stands in for AWS KMS in tests, with its guarantees: a wrapped data key opens only under the
 * master key and the exact encryption context it was generated with. Counts calls, so tests can see
 * that decryption really goes through it.
 */
export class LocalDataKeys implements DataKeyProvider {
  private readonly masterKey = randomBytes(32);
  generated = 0;
  unwrapped = 0;

  generate(context: EncryptionContext): Promise<DataKey> {
    this.generated += 1;
    const plaintext = randomBytes(32);
    const { iv, tag, ciphertext } = seal(
      this.masterKey,
      Buffer.concat([contextDigest(context), plaintext]),
    );
    return Promise.resolve({
      plaintext,
      wrapped: Buffer.concat([iv, tag, ciphertext]),
      masterKeyId: MASTER_KEY_ID,
    });
  }

  unwrap(wrapped: Buffer, masterKeyId: string, context: EncryptionContext): Promise<Buffer> {
    this.unwrapped += 1;
    if (masterKeyId !== MASTER_KEY_ID) {
      return Promise.reject(new Error('IncorrectKeyException'));
    }
    const contents = open(this.masterKey, {
      iv: wrapped.subarray(0, 12),
      tag: wrapped.subarray(12, 28),
      ciphertext: wrapped.subarray(28),
    });
    if (!contents.subarray(0, 32).equals(contextDigest(context))) {
      return Promise.reject(new Error('InvalidCiphertextException'));
    }
    return Promise.resolve(contents.subarray(32));
  }
}
