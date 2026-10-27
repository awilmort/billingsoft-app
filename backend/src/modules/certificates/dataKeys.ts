import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';

/**
 * Whose data key this is. KMS binds a wrapped data key to it and refuses to unwrap it under any
 * other, so a key copied to another Organization's record cannot be opened there.
 */
export type EncryptionContext = Readonly<Record<string, string>>;

export interface DataKey {
  /** The 256-bit key itself. Use it, then zero it (`fill(0)`): it must never be stored. */
  plaintext: Buffer;
  /** The same key, encrypted by the master key: what is stored next to what it encrypts. */
  wrapped: Buffer;
  /** The master key that wrapped it, which is needed to unwrap it again (a KMS key ARN). */
  masterKeyId: string;
}

/**
 * The master key of envelope encryption (BILLINGSOFT_ARCHITECTURE.md §4.4): issues fresh data keys
 * and unwraps them again. The master key itself never leaves it.
 */
export interface DataKeyProvider {
  generate(context: EncryptionContext): Promise<DataKey>;
  /** The plaintext of a wrapped data key; zero it once used. Throws for any other context. */
  unwrap(wrapped: Buffer, masterKeyId: string, context: EncryptionContext): Promise<Buffer>;
}

/** A Buffer over the same memory, so zeroing it zeroes what the SDK returned too. */
function bufferView(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * AWS KMS, as `keyId` (an ARN or `alias/...`), through `client`. Its credentials need only
 * `kms:GenerateDataKey` and `kms:Decrypt` on that key (COMPLIANCE_CHECKLIST.md #19).
 */
export function createKmsDataKeys(client: Pick<KMSClient, 'send'>, keyId: string): DataKeyProvider {
  return {
    async generate(context) {
      const result = await client.send(
        new GenerateDataKeyCommand({
          KeyId: keyId,
          KeySpec: 'AES_256',
          EncryptionContext: context,
        }),
      );
      if (!result.Plaintext || !result.CiphertextBlob || !result.KeyId) {
        throw new Error('KMS GenerateDataKey returned an incomplete response');
      }
      return {
        plaintext: bufferView(result.Plaintext),
        wrapped: Buffer.from(result.CiphertextBlob),
        masterKeyId: result.KeyId,
      };
    },

    async unwrap(wrapped, masterKeyId, context) {
      // Naming the key makes KMS refuse a blob wrapped by any other key.
      const result = await client.send(
        new DecryptCommand({
          CiphertextBlob: wrapped,
          KeyId: masterKeyId,
          EncryptionContext: context,
        }),
      );
      if (!result.Plaintext) throw new Error('KMS Decrypt returned no plaintext');
      return bufferView(result.Plaintext);
    },
  };
}

/**
 * The application's KMS: credentials from the AWS SDK's usual sources (AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY in the environment).
 */
export function createAwsKmsDataKeys(region: string, keyId: string): DataKeyProvider {
  return createKmsDataKeys(new KMSClient({ region }), keyId);
}
