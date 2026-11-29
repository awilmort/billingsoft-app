'use client';

import { useCallback, useEffect, useState } from 'react';

/** What a Turnstile widget was placed on: the API checks the proof was solved for the same form. */
export type TurnstileAction = 'signup' | 'contact' | 'password-reset';

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      appearance: 'interaction-only';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** The widget's public site key. Without one (local development) forms are sent without a proof. */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined;

let loading: Promise<void> | undefined;

/** Loads Cloudflare's script once, from a script of ours: that is what the pages' CSP trusts. */
function loadScript(): Promise<void> {
  loading ??= new Promise<void>((resolve, reject) => {
    if (window.turnstile) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = undefined; // a later form may try again
      reject(new Error('Turnstile could not be loaded'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Cloudflare Turnstile on a public form (bots cannot create accounts or flood inboxes). Put `mount` (a
 * callback ref) as the `ref` of an empty element, keep the submit button disabled until `token` exists, send it as
 * `turnstileToken`, and call `reset()` after every attempt: a token works once.
 *
 * With no `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `enabled` is false and nothing is shown: the API only
 * insists on a proof where it has the secret key (always in production).
 */
export function useTurnstile(action: TurnstileAction) {
  // A callback ref held in state: the widget is rendered once the element exists.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [widgetId, setWidgetId] = useState<string | undefined>(undefined);
  const [token, setToken] = useState<string | undefined>(undefined);
  const enabled = SITE_KEY !== undefined;

  useEffect(() => {
    if (!SITE_KEY || !container) return;
    let cancelled = false;
    let rendered: string | undefined;
    loadScript()
      .then(() => {
        if (cancelled || !window.turnstile) return;
        rendered = window.turnstile.render(container, {
          sitekey: SITE_KEY,
          action,
          // Shown only when Cloudflare cannot decide on its own and needs the person to act.
          appearance: 'interaction-only',
          callback: setToken,
          'expired-callback': () => setToken(undefined),
          'error-callback': () => setToken(undefined),
        });
        setWidgetId(rendered);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (rendered) window.turnstile?.remove(rendered);
    };
  }, [action, container]);

  /** A proof works once: call after each attempt, to ask for a new one. */
  const reset = useCallback(() => {
    setToken(undefined);
    if (widgetId) window.turnstile?.reset(widgetId);
  }, [widgetId]);

  return { mount: setContainer, token, reset, enabled, ready: !enabled || token !== undefined };
}
