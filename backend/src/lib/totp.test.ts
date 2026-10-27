import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  matchTotp,
  totpCode,
  totpProvisioningUri,
  totpStep,
} from './totp';

/** RFC 6238 Appendix B's SHA-1 secret, the ASCII string "12345678901234567890", in base32. */
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

const at = (unixSeconds: number) => new Date(unixSeconds * 1000);

describe('base32', () => {
  it('encodes and decodes RFC 4648 test vectors (without padding)', () => {
    const vectors: [string, string][] = [
      ['', ''],
      ['f', 'MY'],
      ['fo', 'MZXQ'],
      ['foo', 'MZXW6'],
      ['foob', 'MZXW6YQ'],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI'],
    ];
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(Buffer.from(plain))).toBe(encoded);
      expect(base32Decode(encoded).toString()).toBe(plain);
    }
  });

  it('decodes the RFC 6238 secret, case-insensitively and with padding', () => {
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
    expect(base32Decode(`${RFC_SECRET.toLowerCase()}====`).toString()).toBe('12345678901234567890');
  });

  it('refuses characters outside the alphabet', () => {
    expect(() => base32Decode('ABC1')).toThrow();
  });
});

describe('totpCode', () => {
  // RFC 6238 Appendix B (SHA-1); the 6-digit code is the 8-digit vector's last six digits.
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches RFC 6238 at T=%i', (seconds, code) => {
    expect(totpCode(RFC_SECRET, at(seconds))).toBe(code);
  });
});

describe('matchTotp', () => {
  const now = at(1111111111);
  const step = totpStep(now);

  it('accepts the current code and returns its step', () => {
    expect(matchTotp(RFC_SECRET, '050471', now, 0)).toBe(step);
  });

  it('tolerates one step of clock drift either way, and no more', () => {
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, at(1111111111 - 30)), now, 0)).toBe(step - 1);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, at(1111111111 + 30)), now, 0)).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, at(1111111111 - 60)), now, 0)).toBeNull();
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, at(1111111111 + 60)), now, 0)).toBeNull();
  });

  it('refuses a code whose step was already used (no replay)', () => {
    expect(matchTotp(RFC_SECRET, '050471', now, step)).toBeNull();
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, at(1111111111 - 30)), now, step)).toBeNull();
  });

  it.each(['000000', '05047', '0504711', '', 'abcdef'])('refuses %j', (code) => {
    expect(matchTotp(RFC_SECRET, code, now, 0)).toBeNull();
  });
});

describe('generateTotpSecret', () => {
  it('makes a fresh 160-bit base32 secret each time', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(secret);
  });
});

describe('totpProvisioningUri', () => {
  it('builds the URI authenticator apps enroll from', () => {
    expect(totpProvisioningUri(RFC_SECRET, 'ops@billingsoft.net')).toBe(
      `otpauth://totp/BillingSoft%3Aops%40billingsoft.net?secret=${RFC_SECRET}&issuer=BillingSoft&algorithm=SHA1&digits=6&period=30`,
    );
  });
});
