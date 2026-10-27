'use client';

import { useQueryClient } from '@tanstack/react-query';
import { usePlatformMeQuery, PLATFORM_ME_QUERY_KEY } from '@/components/platform/platform-session';
import { SecurityPage } from '@/components/shell/two-factor-settings';
import { platformApi } from '@/lib/api';

/** The console's Security page: the signed-in operator's own two-step verification. */
export function PlatformSecurity() {
  const me = usePlatformMeQuery();
  const queryClient = useQueryClient();
  // Inside the console's shell, which only renders once this query has loaded.
  if (!me.data) return null;
  return (
    <SecurityPage
      enabled={me.data.operator.totpEnabled}
      calls={platformApi.totp}
      onChanged={() => queryClient.invalidateQueries({ queryKey: PLATFORM_ME_QUERY_KEY })}
    />
  );
}
