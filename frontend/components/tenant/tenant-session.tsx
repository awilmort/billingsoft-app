'use client';

import type { MeResponse, Permission } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { api } from '@/lib/api';

/** `GET /api/me`, shared by the shell, the picker and every page through the query cache. */
export function useMeQuery() {
  return useQuery({ queryKey: ['me'], queryFn: api.me });
}

export type ActiveOrganization = NonNullable<MeResponse['activeOrganization']>;

/** A signed-in user acting for an Organization: what every page inside the dashboard shell has. */
export interface TenantSession {
  me: MeResponse;
  organization: ActiveOrganization;
}

const TenantSessionContext = createContext<TenantSession | null>(null);

export const TenantSessionProvider = TenantSessionContext.Provider;

/** The signed-in user and their active Organization. Only inside `TenantShell`. */
export function useTenantSession(): TenantSession {
  const session = useContext(TenantSessionContext);
  if (!session) throw new Error('useTenantSession must be used inside TenantShell');
  return session;
}

/** Whether the active membership grants `permission` (already resolved by the API). */
export function usePermission(permission: Permission): boolean {
  return useTenantSession().organization.permissions.includes(permission);
}
