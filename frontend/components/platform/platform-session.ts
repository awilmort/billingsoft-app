'use client';

import { useQuery } from '@tanstack/react-query';
import { platformApi } from '@/lib/api';

export const PLATFORM_ME_QUERY_KEY = ['platform', 'me'] as const;

/** `GET /api/platform/me`, shared by the console's shell and its pages through the query cache. */
export function usePlatformMeQuery() {
  return useQuery({ queryKey: PLATFORM_ME_QUERY_KEY, queryFn: platformApi.me });
}
