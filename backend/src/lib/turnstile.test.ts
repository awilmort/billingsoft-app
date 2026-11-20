import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createTurnstile } from './turnstile';

const logger = pino({ level: 'silent' });
const answering = (body: object, ok = true) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 500 })));

describe('createTurnstile', () => {
  it('is off without a secret: every check passes', async () => {
    const turnstile = createTurnstile({ secret: undefined, logger });

    expect(turnstile.enabled).toBe(false);
    expect(await turnstile.verify(undefined, { action: 'signup' })).toBe(true);
  });

  it('accepts a token Cloudflare vouches for, sending the secret, the token and the client IP', async () => {
    const fetch = answering({ success: true, action: 'signup' });
    const turnstile = createTurnstile({ secret: 'secret-key-123', logger, fetch });

    expect(await turnstile.verify('token-abc', { action: 'signup', ip: '203.0.113.7' })).toBe(true);

    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const sent = init.body as URLSearchParams;
    expect(Object.fromEntries(sent)).toEqual({
      secret: 'secret-key-123',
      response: 'token-abc',
      remoteip: '203.0.113.7',
    });
  });

  it('refuses a missing token without asking Cloudflare', async () => {
    const fetch = answering({ success: true });
    const turnstile = createTurnstile({ secret: 'secret-key-123', logger, fetch });

    expect(await turnstile.verify(undefined, { action: 'signup' })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses what Cloudflare refuses, and a token solved for another form', async () => {
    const refused = createTurnstile({
      secret: 'secret-key-123',
      logger,
      fetch: answering({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    });
    const wrongForm = createTurnstile({
      secret: 'secret-key-123',
      logger,
      fetch: answering({ success: true, action: 'contact' }),
    });

    expect(await refused.verify('t', { action: 'signup' })).toBe(false);
    expect(await wrongForm.verify('t', { action: 'signup' })).toBe(false);
  });

  it('does not stop the forms when Cloudflare itself cannot be reached or misbehaves', async () => {
    const down = createTurnstile({
      secret: 'secret-key-123',
      logger,
      fetch: vi.fn(() => Promise.reject(new Error('network'))),
    });
    const broken = createTurnstile({
      secret: 'secret-key-123',
      logger,
      fetch: answering({}, false),
    });

    expect(await down.verify('t', { action: 'signup' })).toBe(true);
    expect(await broken.verify('t', { action: 'signup' })).toBe(true);
  });
});
