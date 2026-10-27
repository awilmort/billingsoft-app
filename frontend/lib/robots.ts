/**
 * `robots.txt` for a signed-in surface (app., admin.): nothing there may be crawled; only the
 * marketing site is indexable (BILLINGSOFT_ARCHITECTURE.md §5.5).
 */
export function disallowEverything(): Response {
  return new Response('User-agent: *\nDisallow: /\n', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
