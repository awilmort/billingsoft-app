// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_URL = 'https://app.billingsoft.net/embed/certification?lang=es#secret-of-the-session';
const NEXT_SESSION_URL = 'https://app.billingsoft.net/embed/certification?lang=es#another-secret';

interface Mounted {
  destroy(): void;
}
type Mount = (
  container: HTMLElement,
  options: {
    getSession: () => unknown;
    onEvent?: (event: { type: string; [key: string]: unknown }) => void;
    title?: string;
  },
) => Mounted;

let mount: Mount;
let container: HTMLElement;
let mounted: Mounted | undefined;

beforeAll(() => {
  const script = readFileSync(join(import.meta.dirname, '../public/embed/v1.js'), 'utf8');
  new Function(script)();
  mount = (window as unknown as { BillingSoft: { mount: Mount } }).BillingSoft.mount;
});

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  mounted?.destroy();
  container.remove();
});

const frameOf = () => container.querySelector('iframe');
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The component's page telling the framing page something. */
function messageFromFrame(data: unknown, { origin = 'https://app.billingsoft.net' } = {}) {
  window.dispatchEvent(
    new MessageEvent('message', { data, origin, source: frameOf()!.contentWindow }),
  );
}

describe('BillingSoft.mount', () => {
  it('opens the session the partner’s server made in an iframe, as a page of its own', async () => {
    mounted = mount(container, { getSession: () => Promise.resolve({ url: SESSION_URL }) });
    await settle();

    const frame = frameOf()!;
    expect(frame.src).toBe(SESSION_URL);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
  });

  it('takes the URL as the session’s answer or as a plain string', async () => {
    mounted = mount(container, { getSession: () => SESSION_URL });
    await settle();

    expect(frameOf()!.src).toBe(SESSION_URL);
  });

  it('keeps the iframe as tall as the page says it needs', async () => {
    const onEvent = vi.fn();
    mounted = mount(container, { getSession: () => SESSION_URL, onEvent });
    await settle();

    messageFromFrame({ type: 'billingsoft:resize', height: 731.2 });

    expect(frameOf()!.style.height).toBe('732px');
    expect(onEvent).toHaveBeenCalledWith({ type: 'resize', height: 731.2 });
  });

  it('passes on what happens, without the prefix', async () => {
    const onEvent = vi.fn();
    mounted = mount(container, { getSession: () => SESSION_URL, onEvent });
    await settle();

    messageFromFrame({ type: 'billingsoft:uploaded', state: 'valid' });
    messageFromFrame({ type: 'billingsoft:progress', process: { status: 'in_progress' } });

    expect(onEvent).toHaveBeenNthCalledWith(1, { type: 'uploaded', state: 'valid' });
    expect(onEvent).toHaveBeenNthCalledWith(2, {
      type: 'progress',
      process: { status: 'in_progress' },
    });
  });

  it('ignores messages from any other origin, other window or other kind', async () => {
    const onEvent = vi.fn();
    mounted = mount(container, { getSession: () => SESSION_URL, onEvent });
    await settle();

    messageFromFrame({ type: 'billingsoft:uploaded' }, { origin: 'https://evil.example' });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'billingsoft:uploaded' },
        origin: 'https://app.billingsoft.net',
        source: window,
      }),
    );
    messageFromFrame({ type: 'something-else' });
    messageFromFrame('billingsoft:uploaded');
    messageFromFrame(null);

    expect(onEvent).not.toHaveBeenCalled();
  });

  it('asks for a new session when the page says its own ended, and shows it in a new frame', async () => {
    const getSession = vi
      .fn<() => unknown>()
      .mockReturnValueOnce(SESSION_URL)
      .mockReturnValueOnce(NEXT_SESSION_URL);
    const onEvent = vi.fn();
    mounted = mount(container, { getSession, onEvent });
    await settle();
    const first = frameOf()!;

    messageFromFrame({ type: 'billingsoft:expired' });
    await settle();

    expect(onEvent).toHaveBeenCalledWith({ type: 'expired' });
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    expect(frameOf()).not.toBe(first);
    expect(frameOf()!.src).toBe(NEXT_SESSION_URL);
  });

  it('says so when no session can be had, and shows nothing', async () => {
    const onEvent = vi.fn();
    const failure = new Error('your server is down');
    mounted = mount(container, { getSession: () => Promise.reject(failure), onEvent });
    await settle();

    expect(onEvent).toHaveBeenCalledWith({ type: 'error', error: failure });
    expect(frameOf()).toBeNull();
  });

  it.each(['javascript:alert(1)', 'not a url'])('refuses the session URL %s', async (url) => {
    const onEvent = vi.fn();
    mounted = mount(container, { getSession: () => url, onEvent });
    await settle();

    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(frameOf()).toBeNull();
  });

  it('stops listening and removes the frame when destroyed', async () => {
    const onEvent = vi.fn();
    mounted = mount(container, { getSession: () => SESSION_URL, onEvent });
    await settle();
    const frame = frameOf()!;

    mounted.destroy();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'billingsoft:uploaded' },
        origin: 'https://app.billingsoft.net',
        source: frame.contentWindow,
      }),
    );

    expect(frameOf()).toBeNull();
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('needs a container and a way to get a session', () => {
    expect(() =>
      mount(null as unknown as HTMLElement, { getSession: () => SESSION_URL }),
    ).toThrow();
    expect(() => mount(container, {} as { getSession: () => unknown })).toThrow();
  });
});
