import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, createNonce } from './csp';

describe('contentSecurityPolicy', () => {
  it('lets scripts and styles run only with the nonce, and nothing frame the page', () => {
    const policy = contentSecurityPolicy('abc123', { development: false });

    expect(policy.split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self' 'nonce-abc123' 'strict-dynamic' https://challenges.cloudflare.com",
      "style-src 'self' 'nonce-abc123'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'",
      'frame-src https://challenges.cloudflare.com',
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
  });

  it('lets only the origin it names frame the page, when one is named', () => {
    const policy = contentSecurityPolicy('n', {
      development: false,
      frameAncestor: 'https://app.pilloto.example',
    });

    expect(policy).toContain('frame-ancestors https://app.pilloto.example');
    expect(policy).not.toContain("frame-ancestors 'none'");
  });

  it("allows eval only in development, where React's error overlay needs it", () => {
    expect(contentSecurityPolicy('n', { development: true })).toContain(
      "script-src 'self' 'nonce-n' 'strict-dynamic' https://challenges.cloudflare.com 'unsafe-eval'",
    );
  });
});

describe('createNonce', () => {
  it('makes 128 random bits, new every time', () => {
    const nonce = createNonce();
    expect(atob(nonce)).toHaveLength(16);
    expect(createNonce()).not.toBe(nonce);
  });
});
