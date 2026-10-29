'use client';

import type { CertificationState } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The query of the Organization's certification: what the wizard shows is all derived from it. */
export const CERTIFICATION_QUERY_KEY = ['certification'] as const;

export function useCertification() {
  return useQuery({ queryKey: CERTIFICATION_QUERY_KEY, queryFn: api.certification });
}

/** Puts a state an action answered in the cache, so the wizard shows it without asking again. */
export function useSetCertification() {
  const queryClient = useQueryClient();
  return (state: CertificationState) => queryClient.setQueryData(CERTIFICATION_QUERY_KEY, state);
}
