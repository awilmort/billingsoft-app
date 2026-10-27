'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { isUnauthenticated } from '@/lib/api';
import { currentPath, withNext } from '@/lib/safe-next';

/**
 * Sends the browser to this surface's login, to come back here afterwards, once `error` says the
 * session is missing or over. Returns whether that is happening, so the caller shows nothing else.
 */
export function useLoginRedirect(error: unknown): boolean {
  const router = useRouter();
  const signedOut = isUnauthenticated(error);
  useEffect(() => {
    if (signedOut) router.replace(withNext('/login', currentPath()));
  }, [signedOut, router]);
  return signedOut;
}

/** Signs out with `logout`, forgets every cached response, and goes to the login page. */
export function useSignOut(logout: () => Promise<void>): () => Promise<void> {
  const router = useRouter();
  const queryClient = useQueryClient();
  return async () => {
    await logout();
    queryClient.clear();
    router.replace('/login');
  };
}
