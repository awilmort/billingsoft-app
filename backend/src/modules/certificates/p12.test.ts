import { createPrivateKey, randomBytes, sign, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { combineP12s, createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { InvalidP12Error, readP12, type InvalidP12Reason } from './p12';

/** The reason `readP12` refused the file with. */
async function refusal(
  p12: Buffer,
  password = TEST_P12_PASSWORD,
): Promise<InvalidP12Reason | undefined> {
  try {
    await readP12(p12, password);
  } catch (err) {
    if (err instanceof InvalidP12Error) return err.reason;
    throw err;
  }
  return undefined;
}

describe('readP12', () => {
  it.each(['aes256', '3des'] as const)(
    'returns the key and its certificate, byte for byte as issued (%s)',
    async (algorithm) => {
      const fixture = createTestP12({ algorithm });

      const { privateKeyDer, certificate } = await readP12(fixture.p12, TEST_P12_PASSWORD);

      expect(privateKeyDer).toEqual(fixture.privateKeyDer);
      expect(certificate.raw).toEqual(fixture.certificateDer);
      const data = Buffer.from('<SignedInfo/>');
      const key = createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
      expect(verify('sha256', data, fixture.publicKey, sign('sha256', data, key))).toBe(true);
    },
  );

  it("picks the key's own certificate out of a chain that includes its issuer", async () => {
    const fixture = createTestP12({ withIssuer: true });

    const { certificate } = await readP12(fixture.p12, TEST_P12_PASSWORD);

    expect(certificate.raw).toEqual(fixture.certificateDer);
    expect(certificate.subject).toContain('CN=BillingSoft Test');
    expect(certificate.issuer).toContain('CN=Test CA');
  });

  it('reads a file without an integrity MAC', async () => {
    const fixture = createTestP12({ useMac: false });
    expect((await readP12(fixture.p12, TEST_P12_PASSWORD)).certificate.raw).toEqual(
      fixture.certificateDer,
    );
  });

  it('accepts any key size: judging the key is the custody service’s job', async () => {
    const fixture = createTestP12({ keyBits: 1024, keyName: 'weak' });
    expect((await readP12(fixture.p12, TEST_P12_PASSWORD)).privateKeyDer).toEqual(
      fixture.privateKeyDer,
    );
  });

  describe('refuses', () => {
    it('a wrong password', async () => {
      expect(await refusal(createTestP12().p12, 'otra clave')).toBe('wrong_password');
    });

    it('a wrong password on a file without MAC, which it cannot tell from a damaged file', async () => {
      // Without the MAC, which every CA-issued file has, a wrong password decrypts to garbage
      // that fails wherever it is first parsed: the key bag (wrong password) or another bag.
      for (let attempt = 0; attempt < 10; attempt++) {
        expect(['wrong_password', 'unreadable']).toContain(
          await refusal(createTestP12({ useMac: false }).p12, 'otra clave'),
        );
      }
    });

    it.each([
      ['empty bytes', Buffer.alloc(0)],
      ['random bytes', randomBytes(512)],
      ['a certificate instead of a P12', createTestP12().certificateDer],
    ])('%s as unreadable', async (_name, bytes) => {
      expect(await refusal(bytes)).toBe('unreadable');
    });

    it('a file with no private key', async () => {
      expect(await refusal(createTestP12({ key: 'none' }).p12)).toBe('no_private_key');
    });

    it('a file whose key does not belong to its certificate', async () => {
      expect(await refusal(createTestP12({ key: 'other' }).p12)).toBe('no_matching_certificate');
    });

    it('a file with more than one private key', async () => {
      const combined = combineP12s(
        createTestP12({ useMac: false }).p12,
        createTestP12({ useMac: false, keyName: 'second' }).p12,
      );
      expect(await refusal(combined)).toBe('several_private_keys');
    });

    it('a file that takes longer to decode than allowed, without waiting for it', async () => {
      const started = Date.now();
      await expect(
        readP12(createTestP12().p12, TEST_P12_PASSWORD, { timeoutMs: 1 }),
      ).rejects.toMatchObject({
        reason: 'too_slow',
      });
      expect(Date.now() - started).toBeLessThan(2_000);
    });
  });
});
