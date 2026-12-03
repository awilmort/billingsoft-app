import {
  getRewrittenUrl,
  isRewrite,
  unstable_doesMiddlewareMatch,
} from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { CLIENT_IP_HEADER, EDGE_SECRET_HEADER } from './lib/api-forwarding';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const EDGE_SECRET = 'a-shared-secret-of-at-least-32-characters';

// proxy.ts reads its configuration once, when it is first imported.
let proxyModule: typeof import('./proxy');

beforeAll(async () => {
  vi.stubEnv('MARKETING_ORIGIN', 'https://billingsoft.net');
  vi.stubEnv('APP_ORIGIN', 'https://app.billingsoft.net');
  vi.stubEnv('ADMIN_ORIGIN', 'https://admin.billingsoft.net');
  vi.stubEnv('API_ORIGIN', 'https://billingsoft-api.onrender.com');
  vi.stubEnv('EDGE_SECRET', EDGE_SECRET);
  proxyModule = await import('./proxy');
});

/**
 * The internal path (+ query) `proxy` rewrites a request to. Shaped like a real request: the
 * server's own URL is localhost, and only the Host header says which domain the browser asked for.
 */
function rewrittenPath(host: string, path: string): string | null {
  const request = new NextRequest(`http://localhost:3000${path}`, { headers: { host } });
  const response = proxyModule.proxy(request);
  if (!isRewrite(response)) return null;
  const url = new URL(getRewrittenUrl(response) ?? '');
  return `${url.pathname}${url.search}`;
}

describe('proxy rewrites', () => {
  it.each([
    ['billingsoft.net', '/', '/marketing/es'],
    ['billingsoft.net', '/precios', '/marketing/es/precios'],
    ['billingsoft.net', '/en', '/marketing/en'],
    ['billingsoft.net', '/en/precios', '/marketing/en/precios'],
    ['app.billingsoft.net', '/', '/tenant'],
    ['app.billingsoft.net', '/invoices/42?tab=xml', '/tenant/invoices/42?tab=xml'],
    ['admin.billingsoft.net', '/', '/platform'],
    ['admin.billingsoft.net', '/organizations', '/platform/organizations'],
  ])('%s%s renders %s', (host, path, expected) => {
    expect(rewrittenPath(host, path)).toBe(expected);
  });

  it('never exposes the admin console on another host', () => {
    expect(rewrittenPath('billingsoft.net', '/platform')).toBe('/marketing/es/platform');
    expect(rewrittenPath('app.billingsoft.net', '/platform/organizations')).toBe(
      '/tenant/platform/organizations',
    );
  });

  it('serves the marketing site on a Vercel preview URL', () => {
    expect(rewrittenPath('billingsoft-git-x.vercel.app', '/')).toBe('/marketing/es');
  });

  it.each([
    ['billingsoft.net', '/robots.txt', '/marketing/robots.txt'],
    ['billingsoft.net', '/sitemap.xml', '/marketing/sitemap.xml'],
    ['app.billingsoft.net', '/robots.txt', '/tenant/robots.txt'],
    ['admin.billingsoft.net', '/robots.txt', '/platform/robots.txt'],
  ])('serves %s%s from its own surface (%s)', (host, path, expected) => {
    expect(rewrittenPath(host, path)).toBe(expected);
  });
});

describe('proxy Content-Security-Policy', () => {
  const responseFor = (host: string, path = '/') =>
    proxyModule.proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { host } }));
  const nonceOf = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? '')?.[1];

  it.each(['app.billingsoft.net', 'admin.billingsoft.net'])(
    'gives %s a nonce policy, on the response and on the request Next.js renders',
    (host) => {
      const response = responseFor(host);
      const policy = response.headers.get('Content-Security-Policy');

      expect(policy).toContain("script-src 'self' 'nonce-");
      expect(policy).toContain("'strict-dynamic'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(nonceOf(policy)).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    },
  );

  it('uses a fresh nonce for every response', () => {
    const first = nonceOf(
      responseFor('app.billingsoft.net').headers.get('Content-Security-Policy'),
    );
    const second = nonceOf(
      responseFor('app.billingsoft.net').headers.get('Content-Security-Policy'),
    );
    expect(first).not.toBe(second);
  });

  describe('of the embeddable certification component', () => {
    const embed = (query: string, host = 'app.billingsoft.net', path = '/embed/certification') =>
      responseFor(host, `${path}${query}`).headers.get('Content-Security-Policy');

    it('lets the origin its URL names frame it, and no other', () => {
      expect(embed('?lang=es&origin=https%3A%2F%2Fapp.pilloto.example')).toContain(
        '; frame-ancestors https://app.pilloto.example',
      );
    });

    it.each([
      ['no origin (a page of its own)', ''],
      ['a path in the origin', '?origin=https%3A%2F%2Fapp.pilloto.example%2Fx'],
      ['a policy smuggled in', '?origin=https%3A%2F%2Fa.example%3B%20script-src%20*'],
      ['http outside localhost', '?origin=http%3A%2F%2Fpilloto.example'],
    ])('lets nothing frame it with %s', (_what, query) => {
      expect(embed(query)).toContain("frame-ancestors 'none'");
    });

    it('lets nothing frame any other page, whatever its URL says', () => {
      const origin = '?origin=https%3A%2F%2Fapp.pilloto.example';
      expect(embed(origin, 'app.billingsoft.net', '/invoices')).toContain("frame-ancestors 'none'");
      expect(embed(origin, 'admin.billingsoft.net')).toContain("frame-ancestors 'none'");
    });
  });

  it('leaves the static marketing site and the API alone', () => {
    expect(responseFor('billingsoft.net').headers.get('Content-Security-Policy')).toBeNull();
    expect(
      responseFor('app.billingsoft.net', '/api/me').headers.get('Content-Security-Policy'),
    ).toBeNull();
  });
});

describe('proxy API forwarding', () => {
  it('forwards /api/* on every host to the API, with the edge secret and client IP', () => {
    for (const host of ['app.billingsoft.net', 'admin.billingsoft.net', 'billingsoft.net']) {
      const request = new NextRequest('http://localhost:3000/api/auth/login?x=1', {
        method: 'POST',
        headers: { host, 'x-forwarded-for': '203.0.113.9', [EDGE_SECRET_HEADER]: 'forged' },
      });

      const response = proxyModule.proxy(request);

      expect(isRewrite(response)).toBe(true);
      expect(getRewrittenUrl(response)).toBe(
        'https://billingsoft-api.onrender.com/api/auth/login?x=1',
      );
      expect(response.headers.get(`x-middleware-request-${EDGE_SECRET_HEADER}`)).toBe(EDGE_SECRET);
      expect(response.headers.get(`x-middleware-request-${CLIENT_IP_HEADER}`)).toBe('203.0.113.9');
    }
  });
});

describe('proxy matcher', () => {
  const doesMatch = (url: string) =>
    unstable_doesMiddlewareMatch({ config: proxyModule.config, url });

  it.each(['/', '/invoices', '/invoices/42', '/platform', '/api'])('runs on the page %s', (url) => {
    expect(doesMatch(url)).toBe(true);
  });

  it.each(['/api/health', '/api/auth/login', '/api/documents/42/x.xml'])(
    'runs on the API path %s',
    (url) => {
      expect(doesMatch(url)).toBe(true);
    },
  );

  it.each(['/robots.txt', '/sitemap.xml'])('runs on the per-host file %s', (url) => {
    expect(doesMatch(url)).toBe(true);
  });

  it.each(['/_next/static/chunks/main.js', '/_next/image?url=x', '/icon.svg', '/favicon.ico'])(
    'skips %s',
    (url) => {
      expect(doesMatch(url)).toBe(false);
    },
  );
});
