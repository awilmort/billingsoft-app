import { describe, expect, it } from 'vitest';
import { internalPath, loadSurfaceOrigins, resolveSurface, type SurfaceOrigins } from './surfaces';

const PRODUCTION: SurfaceOrigins = {
  marketing: 'https://billingsoft.net',
  tenant: 'https://app.billingsoft.net',
  platform: 'https://admin.billingsoft.net',
};

const LOCAL: SurfaceOrigins = {
  marketing: 'http://localhost:3000',
  tenant: 'http://app.localhost:3000',
  platform: 'http://admin.localhost:3000',
};

describe('loadSurfaceOrigins', () => {
  it('maps the three environment variables to their surfaces, normalized to bare origins', () => {
    expect(
      loadSurfaceOrigins({
        MARKETING_ORIGIN: 'https://billingsoft.net/',
        APP_ORIGIN: 'https://app.billingsoft.net',
        ADMIN_ORIGIN: 'https://admin.billingsoft.net/some/path',
      }),
    ).toEqual(PRODUCTION);
  });

  it('refuses to start without them, naming every missing variable', () => {
    expect(() => loadSurfaceOrigins({})).toThrow(
      /MARKETING_ORIGIN[\s\S]*APP_ORIGIN[\s\S]*ADMIN_ORIGIN/,
    );
  });

  it('refuses a value that is not an http(s) URL', () => {
    expect(() =>
      loadSurfaceOrigins({
        MARKETING_ORIGIN: 'billingsoft.net',
        APP_ORIGIN: 'ftp://app.billingsoft.net',
        ADMIN_ORIGIN: 'https://admin.billingsoft.net',
      }),
    ).toThrow(/MARKETING_ORIGIN[\s\S]*APP_ORIGIN/);
  });
});

describe('resolveSurface', () => {
  it.each([
    ['billingsoft.net', 'marketing'],
    ['app.billingsoft.net', 'tenant'],
    ['admin.billingsoft.net', 'platform'],
    ['APP.BillingSoft.net', 'tenant'],
  ] as const)('resolves the production host %s to %s', (host, surface) => {
    expect(resolveSurface(host, PRODUCTION)).toBe(surface);
  });

  it.each([
    ['localhost:3000', 'marketing'],
    ['app.localhost:3000', 'tenant'],
    ['admin.localhost:3000', 'platform'],
  ] as const)('resolves the local host %s to %s', (host, surface) => {
    expect(resolveSurface(host, LOCAL)).toBe(surface);
  });

  it.each([
    'billingsoft-git-feature-x.vercel.app',
    'evil.app.billingsoft.net',
    'app.billingsoft.net.evil.com',
    'app.localhost:3001',
    '',
  ])('sends the unrecognized host "%s" to the marketing site, never a sign-in surface', (host) => {
    expect(resolveSurface(host, PRODUCTION)).toBe('marketing');
    expect(resolveSurface(host, LOCAL)).toBe('marketing');
  });
});

describe('internalPath', () => {
  it('maps the root of a surface to its segment', () => {
    expect(internalPath('marketing', '/')).toBe('/marketing/es');
    expect(internalPath('tenant', '/')).toBe('/tenant');
  });

  it('prefixes nested paths with the surface segment', () => {
    expect(internalPath('tenant', '/invoices/123')).toBe('/tenant/invoices/123');
    expect(internalPath('platform', '/organizations')).toBe('/platform/organizations');
  });

  it('gives marketing pages their language, from the URL', () => {
    expect(internalPath('marketing', '/en/precios')).toBe('/marketing/en/precios');
  });

  it('serves robots.txt and sitemap.xml per host, outside any language', () => {
    expect(internalPath('marketing', '/robots.txt')).toBe('/marketing/robots.txt');
    expect(internalPath('marketing', '/sitemap.xml')).toBe('/marketing/sitemap.xml');
    expect(internalPath('tenant', '/robots.txt')).toBe('/tenant/robots.txt');
  });

  it("keeps another surface's segment unreachable by double-prefixing it", () => {
    expect(internalPath('marketing', '/platform')).toBe('/marketing/es/platform');
    expect(internalPath('tenant', '/platform/organizations')).toBe(
      '/tenant/platform/organizations',
    );
  });
});
