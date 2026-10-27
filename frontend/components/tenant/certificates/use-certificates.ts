'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The query of everything under `/api/certificates`: invalidating it refreshes all of it. */
export const CERTIFICATES_QUERY_KEY = ['certificates'] as const;

/** The Organization's certificates, shared by the certificate page and the shell's notice. */
export function useCertificates({ enabled = true } = {}) {
  return useQuery({ queryKey: CERTIFICATES_QUERY_KEY, queryFn: api.certificates, enabled });
}
