'use client';

import { Activity, Building2, ListChecks, Receipt, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { AppShell } from '@/components/shell/app-shell';
import { LanguageSwitcher } from '@/components/shell/language-switcher';
import { FullPageError, FullPageSpinner } from '@/components/shell/status-screens';
import { UserMenu } from '@/components/shell/user-menu';
import { usePlatformMeQuery } from '@/components/platform/platform-session';
import { platformApi } from '@/lib/api';
import { useLoginRedirect, useSignOut } from '@/lib/use-session';
import {
  BILLING_PATH,
  CONTINGENCIES_PATH,
  MONITORING_PATH,
  ONBOARDING_BOARD_PATH,
  ORGANIZATIONS_PATH,
} from '@/lib/platform-routes';
import { useSubmit } from '@/lib/use-submit';

/**
 * The admin console's signed-in frame. Loads `GET /api/platform/me`; without an operator session it
 * goes to the console's login, coming back here afterwards. Operators have no roles: every page of
 * the console is theirs.
 */
export function PlatformShell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const me = usePlatformMeQuery();
  const signingIn = useLoginRedirect(me.error);
  const signOut = useSubmit(useSignOut(platformApi.logout));

  if (me.error && !signingIn) {
    return <FullPageError error={me.error} onRetry={() => void me.refetch()} />;
  }
  if (!me.data || signingIn) return <FullPageSpinner />;

  return (
    <AppShell
      surfaceLabel={t('shell.surface.platform')}
      nav={[
        { href: ORGANIZATIONS_PATH, label: t('platform.nav.organizations'), icon: Building2 },
        { href: BILLING_PATH, label: t('platform.nav.billing'), icon: Receipt },
        { href: ONBOARDING_BOARD_PATH, label: t('platform.nav.onboarding'), icon: ListChecks },
        { href: CONTINGENCIES_PATH, label: t('platform.nav.contingencies'), icon: ShieldAlert },
        { href: MONITORING_PATH, label: t('platform.nav.monitoring'), icon: Activity },
        { href: '/seguridad', label: t('platform.nav.security'), icon: ShieldCheck },
      ]}
      topBarEnd={
        <>
          <LanguageSwitcher />
          <UserMenu
            name={me.data.operator.name}
            email={me.data.operator.email}
            onSignOut={() => void signOut.submit()}
          />
        </>
      }
    >
      <FormError error={signOut.error} />
      {children}
    </AppShell>
  );
}
