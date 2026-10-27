import { NextResponse, type NextRequest } from 'next/server';
import { apiForwardingRequest, loadApiForwardingConfig } from '@/lib/api-forwarding';
import { contentSecurityPolicy, createNonce } from '@/lib/csp';
import { internalPath, loadSurfaceOrigins, resolveSurface } from '@/lib/surfaces';

const origins = loadSurfaceOrigins();
const forwarding = loadApiForwardingConfig();
const development = process.env.NODE_ENV === 'development';

/**
 * Runs before every request this app receives:
 *
 * - `/api/*` is forwarded to the Express API with the edge secret and the browser's IP
 *   (`lib/api-forwarding.ts`), so the API is same-origin for the browser and not callable directly.
 * - Every other path is routed to the surface its host belongs to (`lib/surfaces.ts`); the URL in
 *   the browser never changes: `app.billingsoft.net/invoices` is rendered by `app/tenant/invoices`.
 * - The signed-in surfaces get a Content-Security-Policy with a fresh nonce (`lib/csp.ts`), which
 *   Next.js reads from the request to stamp its own scripts and styles. The marketing site is
 *   static, so it has no per-request nonce to use.
 *
 * This is routing, not a security boundary: the API authorizes every request on its own
 * (BILLINGSOFT_ARCHITECTURE.md §5.2).
 */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    const { url, headers } = apiForwardingRequest(request.nextUrl, request.headers, forwarding);
    return NextResponse.rewrite(url, { request: { headers } });
  }

  // The Host header, not `request.nextUrl.host`: the latter is the server's own configured host
  // (always localhost:3000 under `next dev`), not the host the browser asked for.
  const surface = resolveSurface(request.headers.get('host') ?? '', origins);
  const url = request.nextUrl.clone();
  url.pathname = internalPath(surface, url.pathname);
  if (surface === 'marketing') return NextResponse.rewrite(url);

  const policy = contentSecurityPolicy(createNonce(), { development });
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.rewrite(url, { request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    // The API, whatever its path looks like (a future /api/documents/x.xml included).
    '/api/:path*',
    // Pages: everything except Next.js' own assets and files with an extension (public/ assets,
    // icon.svg and other metadata files)…
    '/((?!api/|_next/static|_next/image|.*\\..*).*)',
    // …but these two files differ per host (lib/surfaces.ts).
    '/robots.txt',
    '/sitemap.xml',
  ],
};
