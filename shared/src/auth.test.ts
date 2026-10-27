import { describe, expect, it } from 'vitest';
import {
  changePasswordRequestSchema,
  loginRequestSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  selectOrganizationRequestSchema,
} from './auth';

describe('loginRequestSchema', () => {
  it('normalizes the email', () => {
    expect(loginRequestSchema.parse({ email: ' Ana@Example.COM ', password: 'x' })).toEqual({
      email: 'ana@example.com',
      password: 'x',
    });
  });

  it('rejects a malformed email and an empty password', () => {
    expect(loginRequestSchema.safeParse({ email: 'ana', password: 'x' }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ email: 'ana@example.com', password: '' }).success).toBe(
      false,
    );
  });

  it('accepts an existing password shorter than the current policy', () => {
    expect(
      loginRequestSchema.safeParse({ email: 'a@example.com', password: 'short' }).success,
    ).toBe(true);
  });
});

describe('the optional TOTP code', () => {
  const base = { email: 'ops@billingsoft.net', password: 'x' };

  it('may be left out', () => {
    expect(loginRequestSchema.parse(base)).toEqual(base);
  });

  it('must be 6 digits when given', () => {
    expect(loginRequestSchema.parse({ ...base, totpCode: ' 123456 ' }).totpCode).toBe('123456');
    for (const totpCode of ['12345', '1234567', 'abcdef', '']) {
      expect(loginRequestSchema.safeParse({ ...base, totpCode }).success).toBe(false);
    }
  });
});

describe('new passwords', () => {
  const change = (newPassword: string) =>
    changePasswordRequestSchema.safeParse({ currentPassword: 'old', newPassword }).success;

  it(`require at least ${PASSWORD_MIN_LENGTH} characters`, () => {
    expect(change('a'.repeat(PASSWORD_MIN_LENGTH - 1))).toBe(false);
    expect(change('a'.repeat(PASSWORD_MIN_LENGTH))).toBe(true);
  });

  it(`allow at most ${PASSWORD_MAX_LENGTH} characters`, () => {
    expect(change('a'.repeat(PASSWORD_MAX_LENGTH))).toBe(true);
    expect(change('a'.repeat(PASSWORD_MAX_LENGTH + 1))).toBe(false);
  });
});

describe('selectOrganizationRequestSchema', () => {
  it('accepts an ObjectId and nothing else', () => {
    expect(
      selectOrganizationRequestSchema.safeParse({ organizationId: '0123456789abcdef01234567' })
        .success,
    ).toBe(true);
    for (const organizationId of ['', 'not-an-id', '0123456789ABCDEF01234567', { $ne: null }]) {
      expect(selectOrganizationRequestSchema.safeParse({ organizationId }).success).toBe(false);
    }
  });
});
