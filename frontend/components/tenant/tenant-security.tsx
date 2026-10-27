'use client';

import { useQueryClient } from '@tanstack/react-query';
import { SecurityPage } from '@/components/shell/two-factor-settings';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';

/** The dashboard's Security page: the signed-in user's own two-step verification. */
export function TenantSecurity() {
  const { me } = useTenantSession();
  const queryClient = useQueryClient();
  return (
    <SecurityPage
      enabled={me.user.totpEnabled}
      calls={api.totp}
      onChanged={() => queryClient.invalidateQueries({ queryKey: ['me'] })}
    />
  );
}
