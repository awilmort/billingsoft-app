'use client';

import { useSyncExternalStore } from 'react';

/** Where the desktop sidebar's collapsed state is remembered, per browser. */
export const SIDEBAR_COLLAPSED_KEY = 'billingsoft:sidebar-collapsed';

const listeners = new Set<() => void>();

/**
 * The state for this page when the browser refuses storage (private modes, blocked cookies): the
 * toggle still works, it is just forgotten on reload.
 */
let unstoredCollapsed = false;

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return unstoredCollapsed;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed it.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function setSidebarCollapsed(collapsed: boolean): void {
  unstoredCollapsed = collapsed;
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
  } catch {
    // Storage refused: `unstoredCollapsed` keeps the choice for this page.
  }
  listeners.forEach((listener) => listener());
}

/** Whether the user collapsed the desktop sidebar to icons; expanded on the server and by default. */
export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore(subscribe, readCollapsed, () => false);
}
