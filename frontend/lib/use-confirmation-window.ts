'use client';

import { useEffect, useState } from 'react';

/** How long a page waits, after coming back from HandyPay, for its confirmation (a webhook). */
export const CONFIRMATION_WINDOW_MS = 30_000;

/**
 * True for the first `CONFIRMATION_WINDOW_MS` after the page opened, then false for good: while it
 * is true a page that came back from HandyPay keeps asking for the state its webhook will change.
 */
export function useConfirmationWindow(): boolean {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpen(false), CONFIRMATION_WINDOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return open;
}
