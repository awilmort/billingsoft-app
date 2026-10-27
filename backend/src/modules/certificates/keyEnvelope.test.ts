import { describe, expect, it, vi } from 'vitest';
import { LocalDataKeys } from '../../../test/dataKeys';
import { openEnvelope, sealEnvelope } from './keyEnvelope';

const SECRET = Buffer.from('PKCS#8 private key bytes');
const CONTEXT = { organizationId: 'org-a', certificateId: 'cert-1' };

describe('sealEnvelope / openEnvelope', () => {
  it('round-trips through a fresh data key', async () => {
    const dataKeys = new LocalDataKeys();

    const envelope = await sealEnvelope(dataKeys, SECRET, CONTEXT);

    expect(await openEnvelope(dataKeys, envelope, CONTEXT)).toEqual(SECRET);
    expect(dataKeys.generated).toBe(1);
    expect(dataKeys.unwrapped).toBe(1);
  });

  it('stores neither the plaintext nor the data key, and zeroes the data key once used', async () => {
    const dataKeys = new LocalDataKeys();
    const generate = vi.spyOn(dataKeys, 'generate');

    const envelope = await sealEnvelope(dataKeys, SECRET, CONTEXT);

    const dataKey = (await generate.mock.results[0]!.value) as { plaintext: Buffer };
    expect(dataKey.plaintext.every((byte) => byte === 0)).toBe(true);
    const stored = Buffer.concat([envelope.wrappedDataKey, envelope.ciphertext]);
    expect(stored.includes(SECRET)).toBe(false);
  });

  it('zeroes the unwrapped data key after opening', async () => {
    const dataKeys = new LocalDataKeys();
    const envelope = await sealEnvelope(dataKeys, SECRET, CONTEXT);
    const unwrap = vi.spyOn(dataKeys, 'unwrap');

    await openEnvelope(dataKeys, envelope, CONTEXT);

    const dataKey = (await unwrap.mock.results[0]!.value) as Buffer;
    expect(dataKey.every((byte) => byte === 0)).toBe(true);
  });

  it('refuses to open under another context, e.g. copied onto another Organization', async () => {
    const dataKeys = new LocalDataKeys();
    const envelope = await sealEnvelope(dataKeys, SECRET, CONTEXT);

    await expect(
      openEnvelope(dataKeys, envelope, { ...CONTEXT, organizationId: 'org-b' }),
    ).rejects.toThrow();
  });

  it('refuses a tampered ciphertext', async () => {
    const dataKeys = new LocalDataKeys();
    const envelope = await sealEnvelope(dataKeys, SECRET, CONTEXT);
    envelope.ciphertext[0]! ^= 1;

    await expect(openEnvelope(dataKeys, envelope, CONTEXT)).rejects.toThrow();
  });
});
