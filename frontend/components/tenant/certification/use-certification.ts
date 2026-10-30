'use client';

import type { CertificationState } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The query of the Organization's certification: what the wizard shows is all derived from it. */
export const CERTIFICATION_QUERY_KEY = ['certification'] as const;

/**
 * How often the page asks again while the automated certification works in the background: often
 * while BillingSoft is working in DGII's portal, so what it does shows as it does it; less while
 * it waits on DGII.
 */
const AUTOMATION_REFRESH_MS = { running: 2_000, waiting: 15_000 } as const;

export function useCertification() {
  return useQuery({
    queryKey: CERTIFICATION_QUERY_KEY,
    queryFn: api.certification,
    refetchInterval: (query) => {
      const state = query.state.data;
      if (state?.mode !== 'automated') return false;
      const { phase } = state.automation;
      return phase === 'running' || phase === 'waiting' ? AUTOMATION_REFRESH_MS[phase] : false;
    },
  });
}

/** Puts a state an action answered in the cache, so the wizard shows it without asking again. */
export function useSetCertification() {
  const queryClient = useQueryClient();
  return (state: CertificationState) => queryClient.setQueryData(CERTIFICATION_QUERY_KEY, state);
}
