import { loadSurfaceOrigins } from '@/lib/surfaces';

export const dynamic = 'force-static';

const { marketing } = loadSurfaceOrigins();

/** billingsoft.net/robots.txt: the one host that may be crawled, pointing at its sitemap. */
export function GET() {
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${marketing}/sitemap.xml\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
