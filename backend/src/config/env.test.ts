import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const EDGE_SECRET = 'x'.repeat(48);
const TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const VALID = {
  MONGODB_URI: 'mongodb://localhost:27017/billingsoft',
  DGII_ENVIRONMENT: 'testecf',
  APP_ORIGIN: 'http://app.localhost:3000',
  ADMIN_ORIGIN: 'http://admin.localhost:3000',
  MARKETING_ORIGIN: 'http://localhost:3000',
  EDGE_SECRET,
  TOTP_ENCRYPTION_KEY,
  AWS_REGION: 'us-east-1',
  KMS_KEY_ID: 'alias/billingsoft-dev-cert-custody',
  CONTACT_NOTIFICATION_EMAIL: 'ventas@billingsoft.net',
};

function errorMessageOf(source: Record<string, string>): string {
  try {
    loadEnv(source);
  } catch (err) {
    return (err as Error).message;
  }
  return '';
}

describe('loadEnv', () => {
  it('applies defaults to the optional variables', () => {
    expect(loadEnv(VALID)).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      MONGODB_URI: VALID.MONGODB_URI,
      LOG_LEVEL: 'info',
      TRUST_PROXY: 0,
      DGII_ENVIRONMENT: 'testecf',
      APP_ORIGIN: 'http://app.localhost:3000',
      ADMIN_ORIGIN: 'http://admin.localhost:3000',
      MARKETING_ORIGIN: 'http://localhost:3000',
      EDGE_SECRET,
      TOTP_ENCRYPTION_KEY,
      AWS_REGION: 'us-east-1',
      KMS_KEY_ID: 'alias/billingsoft-dev-cert-custody',
      CONTACT_NOTIFICATION_EMAIL: 'ventas@billingsoft.net',
      EMAIL_TRANSPORT: 'log',
    });
  });

  it('coerces numeric variables and normalizes the origin', () => {
    const env = loadEnv({
      ...VALID,
      PORT: '8080',
      TRUST_PROXY: '1',
      APP_ORIGIN: 'https://app.billingsoft.net/',
    });
    expect(env.PORT).toBe(8080);
    expect(env.TRUST_PROXY).toBe(1);
    expect(env.APP_ORIGIN).toBe('https://app.billingsoft.net');
  });

  it('accepts an Atlas SRV connection string', () => {
    const uri = 'mongodb+srv://user:pass@cluster0.example.mongodb.net/billingsoft';
    expect(loadEnv({ ...VALID, MONGODB_URI: uri }).MONGODB_URI).toBe(uri);
  });

  it('names every invalid variable in a single error', () => {
    const message = errorMessageOf({ DGII_ENVIRONMENT: 'production', PORT: '0' });
    for (const name of [
      'MONGODB_URI',
      'DGII_ENVIRONMENT',
      'PORT',
      'APP_ORIGIN',
      'ADMIN_ORIGIN',
      'MARKETING_ORIGIN',
      'EDGE_SECRET',
      'TOTP_ENCRYPTION_KEY',
      'AWS_REGION',
      'KMS_KEY_ID',
      'CONTACT_NOTIFICATION_EMAIL',
    ]) {
      expect(message).toContain(name);
    }
  });

  it('never echoes the rejected value, which may be a secret', () => {
    const message = errorMessageOf({
      ...VALID,
      MONGODB_URI: 'postgres://admin:s3cr3t-password@db.example.com/app',
      EDGE_SECRET: 'too-short-secret',
    });
    expect(message).toContain('MONGODB_URI');
    expect(message).toContain('EDGE_SECRET');
    expect(message).not.toContain('s3cr3t-password');
    expect(message).not.toContain('too-short-secret');
  });

  it('requires the TOTP encryption key to be exactly 256 bits', () => {
    for (const bytes of [16, 31, 33, 64]) {
      const key = Buffer.alloc(bytes, 1).toString('base64');
      expect(errorMessageOf({ ...VALID, TOTP_ENCRYPTION_KEY: key })).toContain(
        'TOTP_ENCRYPTION_KEY',
      );
    }
    expect(errorMessageOf({ ...VALID, TOTP_ENCRYPTION_KEY: 'not base64 at all!' })).toContain(
      'TOTP_ENCRYPTION_KEY',
    );
  });

  it('accepts a KMS key ARN or alias, and nothing else', () => {
    const arn = 'arn:aws:kms:us-east-1:615583899629:key/15919a14-bc09-4a7f-83f0-3f0693cb6bd8';
    expect(loadEnv({ ...VALID, KMS_KEY_ID: arn }).KMS_KEY_ID).toBe(arn);
    for (const keyId of ['', 'billingsoft-dev-cert-custody', 'arn:aws:s3:::bucket']) {
      expect(errorMessageOf({ ...VALID, KMS_KEY_ID: keyId })).toContain('KMS_KEY_ID');
    }
  });

  it('refuses the log email transport in production', () => {
    expect(errorMessageOf({ ...VALID, NODE_ENV: 'production' })).toContain('EMAIL_TRANSPORT');
  });

  it('requires a sender and an API key with resend', () => {
    const message = errorMessageOf({ ...VALID, EMAIL_TRANSPORT: 'resend' });
    expect(message).toContain('EMAIL_FROM');
    expect(message).toContain('RESEND_API_KEY');

    expect(
      loadEnv({
        ...VALID,
        NODE_ENV: 'production',
        OPERATIONS_ALERT_EMAIL: 'operaciones@billingsoft.net',
        EMAIL_TRANSPORT: 'resend',
        EMAIL_FROM: 'BillingSoft <no-reply@billingsoft.net>',
        RESEND_API_KEY: 're_test',
      }).EMAIL_TRANSPORT,
    ).toBe('resend');
  });

  it('boots without the Turnstile secret, in production too: the person check is just off', () => {
    const production = {
      ...VALID,
      NODE_ENV: 'production',
      OPERATIONS_ALERT_EMAIL: 'operaciones@billingsoft.net',
      EMAIL_TRANSPORT: 'resend',
      EMAIL_FROM: 'BillingSoft <no-reply@billingsoft.net>',
      RESEND_API_KEY: 're_test',
    };
    expect(loadEnv(production).TURNSTILE_SECRET_KEY).toBeUndefined();
    expect(
      loadEnv({ ...production, TURNSTILE_SECRET_KEY: 'turnstile-secret-test' })
        .TURNSTILE_SECRET_KEY,
    ).toBe('turnstile-secret-test');
    expect(loadEnv({ ...VALID, TURNSTILE_SECRET_KEY: '' }).TURNSTILE_SECRET_KEY).toBeUndefined();
  });

  it('requires the operators’ alert address in production only', () => {
    const production = {
      ...VALID,
      NODE_ENV: 'production',
      EMAIL_TRANSPORT: 'resend',
      EMAIL_FROM: 'BillingSoft <no-reply@billingsoft.net>',
      RESEND_API_KEY: 're_test',
    };
    expect(errorMessageOf(production)).toContain('OPERATIONS_ALERT_EMAIL');
    expect(errorMessageOf({ ...production, OPERATIONS_ALERT_EMAIL: 'no es un correo' })).toContain(
      'OPERATIONS_ALERT_EMAIL',
    );
    expect(loadEnv(VALID).OPERATIONS_ALERT_EMAIL).toBeUndefined();
    expect(
      loadEnv({ ...VALID, OPERATIONS_ALERT_EMAIL: '' }).OPERATIONS_ALERT_EMAIL,
    ).toBeUndefined();
  });

  it('allows issuing BillingSoft’s own e-CF from a test environment only outside production', () => {
    expect(loadEnv({ ...VALID, BILLING_ISSUER_ANY_ENVIRONMENT: 'true' })).toMatchObject({
      BILLING_ISSUER_ANY_ENVIRONMENT: 'true',
    });
    expect(
      errorMessageOf({
        ...VALID,
        NODE_ENV: 'production',
        EMAIL_TRANSPORT: 'resend',
        EMAIL_FROM: 'BillingSoft <no-reply@billingsoft.net>',
        RESEND_API_KEY: 're_test',
        OPERATIONS_ALERT_EMAIL: 'operaciones@billingsoft.net',
        BILLING_ISSUER_ANY_ENVIRONMENT: 'true',
      }),
    ).toContain('BILLING_ISSUER_ANY_ENVIRONMENT');
  });

  describe('HandyPay', () => {
    const KEYS = { HANDYPAY_WEBHOOK_SECRET: 'whsec_1234567890' };

    it('is off by default and needs nothing', () => {
      expect(loadEnv(VALID).HANDYPAY_ENABLED).toBeUndefined();
    });

    it('needs both secrets once it is on', () => {
      const message = errorMessageOf({ ...VALID, HANDYPAY_ENABLED: 'true' });
      expect(message).toContain('HANDYPAY_API_KEY');
      expect(message).toContain('HANDYPAY_WEBHOOK_SECRET');
    });

    it('refuses a sandbox key in production, and a live key anywhere else, without echoing it', () => {
      const production = {
        ...VALID,
        NODE_ENV: 'production',
        EMAIL_TRANSPORT: 'resend',
        EMAIL_FROM: 'a@b.co',
        RESEND_API_KEY: 'resend-key',
        OPERATIONS_ALERT_EMAIL: 'ops@billingsoft.net',
        ...KEYS,
      };
      const sandboxInProduction = errorMessageOf({
        ...production,
        HANDYPAY_API_KEY: 'hp_test_abcdef123456',
      });
      expect(sandboxInProduction).toContain('sandbox');
      expect(sandboxInProduction).not.toContain('hp_test_abcdef123456');
      expect(errorMessageOf({ ...production, HANDYPAY_API_KEY: 'hp_live_abcdef123456' })).toBe('');
      expect(
        errorMessageOf({ ...VALID, ...KEYS, HANDYPAY_API_KEY: 'hp_live_abcdef123456' }),
      ).toContain('live');
      expect(
        errorMessageOf({ ...VALID, ...KEYS, HANDYPAY_API_KEY: 'sk_something_else' }),
      ).toContain('hp_test_');
    });
  });
});
