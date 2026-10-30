import { typescriptConfig } from '../eslint.base.mjs';

const CUSTODY_ONLY =
  'Key material stays inside src/modules/certificates; sign through certificateCustody.ts.';

export default [
  ...typescriptConfig(import.meta.dirname),
  {
    // Raw driver access bypasses tenantScopedPlugin (BILLINGSOFT_ARCHITECTURE.md §5.1.1). Allowed
    // only in src/db (infrastructure) and in tests, which inspect stored documents directly.
    files: ['src/**/*.ts'],
    ignores: ['src/db/**', 'src/**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='collection']",
          message:
            'Raw collection access bypasses tenant scoping. Use the Mongoose model, or a reviewed helper in src/db.',
        },
      ],
    },
  },
  {
    // Certificate custody is the only code that may hold a decrypted private key
    // (src/modules/certificates/THREAT_MODEL.md). Outside it, nothing reaches the P12 reader, the
    // key envelope, node-forge or the KMS SDK: the rest of the API signs through
    // certificateCustody.ts, which never hands a key out.
    files: ['src/**/*.ts'],
    ignores: ['src/modules/certificates/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'node-forge', message: CUSTODY_ONLY },
            { name: '@aws-sdk/client-kms', message: CUSTODY_ONLY },
            // cheerio's main entry imports `undici`, which installs itself as the HTTP client of
            // every `fetch` in the process, DGII's calls included. `slim` does not.
            { name: 'cheerio', message: "Import from 'cheerio/slim', which leaves `fetch` alone." },
          ],
          patterns: [
            {
              group: ['**/certificates/p12', '**/certificates/keyEnvelope'],
              message: CUSTODY_ONLY,
            },
          ],
        },
      ],
    },
  },
];
