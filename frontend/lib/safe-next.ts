/** Where the login page sends the user back to after signing in. */
export const NEXT_PARAM = 'next';

const SAME_SITE = 'https://same-site.invalid';

/**
 * `next` if it is a path on this same site, otherwise `fallback`. Parsing it against a placeholder
 * origin and checking the origin did not change rejects every way out — `//evil.example`,
 * `/\evil.example`, `https://evil.example`, tabs and newlines the URL parser strips — so a crafted
 * login link can never redirect to another site (open redirect).
 */
export function safeNextPath(next: string | null | undefined, fallback = '/'): string {
  if (!next?.startsWith('/')) return fallback;
  try {
    const url = new URL(next, SAME_SITE);
    return url.origin === SAME_SITE ? `${url.pathname}${url.search}${url.hash}` : fallback;
  } catch {
    return fallback;
  }
}

/** `path` with `?next=` set to `returnTo`, unless that is just the home page. */
export function withNext(path: string, returnTo: string): string {
  return returnTo === '/' ? path : `${path}?${NEXT_PARAM}=${encodeURIComponent(returnTo)}`;
}

/** The page the browser is on (path and query), to come back to after a detour. */
export function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}
