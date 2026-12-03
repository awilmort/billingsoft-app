/**
 * The signed-in surfaces' Content-Security-Policy (BILLINGSOFT_ARCHITECTURE.md §5.5): scripts and
 * styles run only with this request's nonce (Next.js adds it to its own tags), everything else
 * only from this origin — the API included, which is same-origin by design. Nothing may frame the
 * pages, and forms post only here. The one outside party is Cloudflare Turnstile (the password-reset
 * form's person check): its script and the widget's frame.
 *
 * The one page that may be framed is the embeddable certification component, and only by the
 * origin its session was made for (`frameAncestor`: BILLINGSOFT_ARCHITECTURE.md §6.5).
 *
 * Development additionally needs `'unsafe-eval'`: React uses eval there to rebuild server error
 * stacks, never in production.
 */
export function contentSecurityPolicy(
  nonce: string,
  { development, frameAncestor }: { development: boolean; frameAncestor?: string },
) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    'frame-src https://challenges.cloudflare.com',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestor ?? "'none'"}`,
  ].join('; ');
}

/** 128 random bits, base64: unguessable, and new for every response. */
export function createNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
