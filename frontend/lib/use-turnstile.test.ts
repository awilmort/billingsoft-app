/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  delete window.turnstile;
});

/** The site key is read when the module loads, so each test loads a fresh copy. */
async function loadHook(siteKey: string) {
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', siteKey);
  vi.resetModules();
  return (await import('./use-turnstile')).useTurnstile;
}

describe('useTurnstile', () => {
  it('is disabled, and never blocks the form, without a site key', async () => {
    const useTurnstile = await loadHook('');
    const { result } = renderHook(() => useTurnstile('signup'));

    expect(result.current.enabled).toBe(false);
    expect(result.current.ready).toBe(true);
  });

  it('asks Cloudflare to show the widget only when the person must interact, and is ready once solved', async () => {
    const render = vi.fn(() => 'widget-1');
    window.turnstile = { render, reset: vi.fn(), remove: vi.fn() };
    const useTurnstile = await loadHook('site-key');
    const { result } = renderHook(() => useTurnstile('contact'));

    act(() => result.current.mount(document.createElement('div')));
    await waitFor(() => expect(render).toHaveBeenCalled());

    const options = (render.mock.calls[0] as unknown as [HTMLElement, Record<string, unknown>])[1];
    expect(options).toMatchObject({
      sitekey: 'site-key',
      action: 'contact',
      appearance: 'interaction-only',
    });
    expect(result.current.ready).toBe(false);

    act(() => (options.callback as (token: string) => void)('proof'));
    expect(result.current.token).toBe('proof');
    expect(result.current.ready).toBe(true);
  });
});
