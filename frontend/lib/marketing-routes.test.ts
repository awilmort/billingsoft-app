import { describe, expect, it } from 'vitest';
import { MARKETING_PAGES, marketingInternalPath, marketingPath } from './marketing-routes';

describe('marketingPath', () => {
  it('puts Spanish at the root and English under /en, with the same slugs', () => {
    expect(marketingPath('home', 'es')).toBe('/');
    expect(marketingPath('home', 'en')).toBe('/en');
    expect(marketingPath('pricing', 'es')).toBe('/precios');
    expect(marketingPath('pricing', 'en')).toBe('/en/precios');
  });
});

describe('marketingInternalPath', () => {
  it.each([
    ['/', '/marketing/es'],
    ['/precios', '/marketing/es/precios'],
    ['/en', '/marketing/en'],
    ['/en/', '/marketing/en'],
    ['/en/precios', '/marketing/en/precios'],
  ])('renders %s from %s', (pathname, internal) => {
    expect(marketingInternalPath(pathname)).toBe(internal);
  });

  it('never gives a page a second URL', () => {
    expect(marketingInternalPath('/es/precios')).toBe('/marketing/es/es/precios');
    expect(marketingInternalPath('/english')).toBe('/marketing/es/english');
  });

  it('round-trips every page in every language', () => {
    for (const page of Object.keys(MARKETING_PAGES) as (keyof typeof MARKETING_PAGES)[]) {
      const slug = MARKETING_PAGES[page];
      const suffix = slug === '/' ? '' : slug;
      expect(marketingInternalPath(marketingPath(page, 'es'))).toBe(`/marketing/es${suffix}`);
      expect(marketingInternalPath(marketingPath(page, 'en'))).toBe(`/marketing/en${suffix}`);
    }
  });
});
