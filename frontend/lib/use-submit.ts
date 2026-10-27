'use client';

import { useState } from 'react';
import { ApiError } from '@/lib/api';

/**
 * Runs a form's async action, tracking whether it is in flight and the error it failed with (if
 * any), and ignoring repeat submissions while one is pending.
 */
export function useSubmit<Args extends unknown[]>(action: (...args: Args) => Promise<void>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(...args: Args): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setError(null);
    try {
      await action(...args);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setPending(false);
    }
  }

  const fieldErrors = error instanceof ApiError ? (error.fields ?? {}) : {};
  return { submit, pending, error, fieldErrors };
}
