import { PERMISSIONS } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { PRIVACY_POLICY } from '@/content/legal/privacy';
import { TERMS_OF_SERVICE } from '@/content/legal/terms';
import { MARKETING_PAGES } from '@/lib/marketing-routes';
import en from './en.json';
import es from './es.json';

/** Every leaf of a message tree, as `path.to.key` → text. */
function leaves(tree: object, prefix = ''): Map<string, unknown> {
  const result = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object') {
      for (const [leaf, text] of leaves(value as object, path)) result.set(leaf, text);
    } else {
      result.set(path, value);
    }
  }
  return result;
}

const lookup = (tree: object, path: string): unknown =>
  path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], tree);

describe('the message catalogs', () => {
  it('have exactly the same keys in Spanish and English', () => {
    expect([...leaves(en).keys()].sort()).toEqual([...leaves(es).keys()].sort());
  });

  it('have no empty messages', () => {
    for (const catalog of [es, en]) {
      for (const [path, text] of leaves(catalog)) {
        expect(typeof text === 'string' && text.trim().length > 0, path).toBe(true);
      }
    }
  });

  it('label every permission of the shared catalog', () => {
    for (const catalog of [es, en]) {
      for (const permission of PERMISSIONS) {
        expect(typeof lookup(catalog.permissions, permission), permission).toBe('string');
      }
    }
  });

  it('give every marketing page a title and description', () => {
    for (const catalog of [es, en]) {
      for (const page of Object.keys(MARKETING_PAGES)) {
        expect(lookup(catalog.marketing.meta, `${page}.title`), page).toEqual(expect.any(String));
        expect(lookup(catalog.marketing.meta, `${page}.description`), page).toEqual(
          expect.any(String),
        );
      }
    }
  });

  it('never claim a DGII certification or PSFE authorization (not granted yet)', () => {
    const claims =
      /certificad[oa]s? (por|ante) la DGII|proveedor autorizado|authorized provider|DGII[- ]certified|certified by the DGII/i;
    for (const catalog of [es, en]) {
      for (const [path, text] of leaves(catalog)) {
        expect(claims.test(String(text)), path).toBe(false);
      }
    }
  });
});

describe('the legal documents', () => {
  it.each([
    ['terms', TERMS_OF_SERVICE],
    ['privacy', PRIVACY_POLICY],
  ])('%s has the same sections in both languages', (_name, document) => {
    expect(document.en).toHaveLength(document.es.length);
    document.es.forEach((section, index) => {
      expect(document.en[index]!.paragraphs, section.heading).toHaveLength(
        section.paragraphs.length,
      );
    });
    expect(document.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
