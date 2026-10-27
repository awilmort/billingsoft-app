/**
 * The signed-in surfaces' Content-Security-Policy (BILLINGSOFT_ARCHITECTURE.md §5.5): scripts and
 * styles run only with this request's nonce (Next.js adds it to its own tags), everything else
 * only from this origin — the API included, which is same-origin by design. Nothing may frame the
 * pages, and forms post only here.
 *
 * Development additionally needs `'unsafe-eval'`: React uses eval there to rebuild server error
 * stacks, never in production.
 */
export function contentSecurityPolicy(nonce: string, { development }: { development: boolean }) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** 128 random bits, base64: unguessable, and new for every response. */
export function createNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
