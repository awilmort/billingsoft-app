import { DecryptCommand, GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { describe, expect, it, vi } from 'vitest';
import { createKmsDataKeys } from './dataKeys';

const KEY_ALIAS = 'alias/billingsoft-test';
const KEY_ARN = 'arn:aws:kms:us-east-1:000000000000:key/1234';
const CONTEXT = { organizationId: 'org-a', certificateId: 'cert-1' };

/** A KMS client whose `send` answers `response`, recording the command it was given. */
function clientAnswering(response: object) {
  const send = vi.fn((_command: unknown) => Promise.resolve(response));
  return { client: { send } as never, send };
}

describe('createKmsDataKeys (AWS KMS)', () => {
  it('generates an AES-256 data key under the configured key and context', async () => {
    const plaintext = new Uint8Array(32).fill(7);
    const { client, send } = clientAnswering({
      Plaintext: plaintext,
      CiphertextBlob: new Uint8Array([1, 2, 3]),
      KeyId: KEY_ARN,
    });

    const dataKey = await createKmsDataKeys(client, KEY_ALIAS).generate(CONTEXT);

    const command = send.mock.calls[0]![0];
    expect(command).toBeInstanceOf(GenerateDataKeyCommand);
    expect((command as GenerateDataKeyCommand).input).toEqual({
      KeyId: KEY_ALIAS,
      KeySpec: 'AES_256',
      EncryptionContext: CONTEXT,
    });
    expect(dataKey).toEqual({
      plaintext: Buffer.alloc(32, 7),
      wrapped: Buffer.from([1, 2, 3]),
      masterKeyId: KEY_ARN,
    });
  });

  it("hands out the SDK's own plaintext memory, so zeroing the key zeroes every copy", async () => {
    const plaintext = new Uint8Array(32).fill(7);
    const { client } = clientAnswering({
      Plaintext: plaintext,
      CiphertextBlob: new Uint8Array([1]),
      KeyId: KEY_ARN,
    });

    (await createKmsDataKeys(client, KEY_ALIAS).generate(CONTEXT)).plaintext.fill(0);

    expect(plaintext.every((byte) => byte === 0)).toBe(true);
  });

  it('unwraps with the key that wrapped the data key and the same context', async () => {
    const { client, send } = clientAnswering({ Plaintext: new Uint8Array(32).fill(9) });

    const plaintext = await createKmsDataKeys(client, KEY_ALIAS).unwrap(
      Buffer.from([1, 2, 3]),
      KEY_ARN,
      CONTEXT,
    );

    const command = send.mock.calls[0]![0];
    expect(command).toBeInstanceOf(DecryptCommand);
    expect((command as DecryptCommand).input).toEqual({
      CiphertextBlob: Buffer.from([1, 2, 3]),
      KeyId: KEY_ARN,
      EncryptionContext: CONTEXT,
    });
    expect(plaintext).toEqual(Buffer.alloc(32, 9));
  });

  it.each([
    ['no plaintext', { CiphertextBlob: new Uint8Array([1]), KeyId: KEY_ARN }],
    ['no wrapped key', { Plaintext: new Uint8Array(32), KeyId: KEY_ARN }],
    ['no key id', { Plaintext: new Uint8Array(32), CiphertextBlob: new Uint8Array([1]) }],
  ])('refuses a generated key with %s', async (_name, response) => {
    const { client } = clientAnswering(response);
    await expect(createKmsDataKeys(client, KEY_ALIAS).generate(CONTEXT)).rejects.toThrow(
      /incomplete/,
    );
  });

  it('refuses an unwrap that returns no plaintext', async () => {
    const { client } = clientAnswering({});
    await expect(
      createKmsDataKeys(client, KEY_ALIAS).unwrap(Buffer.from([1]), KEY_ARN, CONTEXT),
    ).rejects.toThrow(/no plaintext/);
  });

  it("passes KMS's own refusals on", async () => {
    const send = vi.fn(() => Promise.reject(new Error('AccessDeniedException')));
    await expect(createKmsDataKeys({ send } as never, KEY_ALIAS).generate(CONTEXT)).rejects.toThrow(
      'AccessDeniedException',
    );
  });
});
