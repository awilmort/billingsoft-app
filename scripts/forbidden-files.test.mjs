import { describe, expect, it } from 'vitest';
import { findForbiddenFiles, forbiddenReason } from './forbidden-files.mjs';

describe('forbiddenReason', () => {
  it.each(['.env', 'backend/.env', '.env.local', 'frontend/.env.production', 'prod.env'])(
    'refuses the environment file %s',
    (path) => {
      expect(forbiddenReason(path)).toBe('environment file (.env*, *.env)');
    },
  );

  it.each([
    'billingsoft.p12',
    'certs/Client.PFX',
    'backend/tmp/server.pem',
    'private.key',
    'ca/root.crt',
    'issuer.cer',
  ])('refuses the certificate or key file %s', (path) => {
    expect(forbiddenReason(path)).toBe('certificate or private key');
  });

  it.each(['admin_accessKeys.csv', 'Downloads/credentials.csv', 'rootkey.csv'])(
    'refuses the access-key download %s',
    (path) => {
      expect(forbiddenReason(path)).toBe('access-key CSV');
    },
  );

  it.each([
    'backend/.env.example',
    'frontend/.env.example',
    'README.md',
    'backend/src/certificates/certificate.service.ts',
    'reports/invoices.csv',
    'frontend/app/key-features/page.tsx',
  ])('allows %s', (path) => {
    expect(forbiddenReason(path)).toBeNull();
  });
});

describe('findForbiddenFiles', () => {
  it('returns only the forbidden paths, each with its reason', () => {
    expect(findForbiddenFiles(['README.md', 'backend/.env', 'cert.p12'])).toEqual([
      { path: 'backend/.env', reason: 'environment file (.env*, *.env)' },
      { path: 'cert.p12', reason: 'certificate or private key' },
    ]);
  });

  it('returns an empty list when nothing is forbidden', () => {
    expect(findForbiddenFiles(['README.md', 'package.json'])).toEqual([]);
  });
});
