import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Forms are checked in the browser, with the same `shared` schema the API uses, before anything is
 * sent (BILLINGSOFT_ARCHITECTURE.md §5.5): `useApiForm` (react-hook-form) or `useSchemaSubmit`
 * (fields in state). A component that has inputs and sends them through plain `useSubmit` calls the
 * API on a form with empty or wrong fields, and only learns it was wrong from the answer.
 *
 * This fails for a new such component. The list below is the debt that remains: forms not yet moved
 * to a validating hook. It only ever shrinks — moving one over makes the second test fail until it
 * is taken off the list.
 */
const NOT_YET_VALIDATED = new Set([
  // Platform console (BillingSoft's operators).
  'components/platform/billing/charge-dialog.tsx',
  'components/platform/billing/generate-charge-dialog.tsx',
  'components/platform/billing/organizations-tab.tsx',
  'components/platform/billing/payment-actions.tsx',
  'components/platform/billing/plans-tab.tsx',
  'components/platform/billing/price-changes.tsx',
  'components/platform/billing/record-payment-dialog.tsx',
  'components/platform/billing/settings-tab.tsx',
  'components/platform/organization-detail.tsx',
  'components/platform/plan-discount.tsx',
  // Dashboard.
  'components/tenant/billing/documents.tsx',
  'components/tenant/certification/set-panel.tsx',
  'components/tenant/certification/sign-file-card.tsx',
  'components/tenant/subscription/buy-transactions.tsx',
]);

const INPUT = /<(FormField|Input|input|SelectField|TextAreaField|Textarea)\b/;
const PLAIN_SUBMIT = /\buseSubmit\(/;
const VALIDATING = /\b(useSchemaSubmit|useApiForm)\b/;

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourcesUnder(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

const root = fileURLToPath(new URL('..', import.meta.url));
const unvalidated = ['components', 'app']
  .flatMap((directory) => sourcesUnder(join(root, directory)))
  .filter((path) => {
    const source = readFileSync(path, 'utf8');
    return INPUT.test(source) && PLAIN_SUBMIT.test(source) && !VALIDATING.test(source);
  })
  .map((path) => relative(root, path).replaceAll('\\', '/'))
  .sort();

describe('forms are validated before they are sent', () => {
  it('has no new form that sends its inputs without checking them first', () => {
    expect(unvalidated.filter((path) => !NOT_YET_VALIDATED.has(path))).toEqual([]);
  });

  it('keeps the list of exceptions honest: a form that now validates comes off it', () => {
    expect([...NOT_YET_VALIDATED].filter((path) => !unvalidated.includes(path))).toEqual([]);
  });
});
