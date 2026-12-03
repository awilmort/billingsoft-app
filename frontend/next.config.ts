import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

/**
 * Nothing may frame the app, but the embeddable certification component (§6.5): whether it may be
 * framed, and by whom, is the Content-Security-Policy's `frame-ancestors` (proxy.ts), which a
 * blanket `X-Frame-Options: DENY` would override in the browsers that honor it.
 */
const noFraming = { key: 'X-Frame-Options', value: 'DENY' };

/**
 * `/api/*` is forwarded to the Express API by proxy.ts, which can add the edge secret. The signed-in
 * surfaces' Content-Security-Policy is set there too: it carries a fresh nonce per request.
 */
const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The shared package is consumed as TypeScript source.
  transpilePackages: ['@billingsoft/shared'],
  experimental: {
    // Each surface has its own root layout; this 404 serves a URL no surface's route matches.
    globalNotFound: true,
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/((?!embed/certification$).*)', headers: [noFraming] },
    ];
  },
};

export default createNextIntlPlugin('./i18n/request.ts')(nextConfig);
