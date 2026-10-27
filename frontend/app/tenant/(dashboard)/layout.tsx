import type { ReactNode } from 'react';
import { TenantShell } from '@/components/tenant/tenant-shell';

/** Every signed-in dashboard page: inside the shell, which requires a session and an Organization. */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <TenantShell>{children}</TenantShell>;
}
