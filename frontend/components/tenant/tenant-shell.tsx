'use client';

import {
  BadgeCheck,
  CreditCard,
  FileKey,
  FileText,
  House,
  Inbox,
  KeyRound,
  ListOrdered,
  Plug,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  Building2,
  Users,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { AppShell, type NavItem } from '@/components/shell/app-shell';
import { LanguageSwitcher } from '@/components/shell/language-switcher';
import { FullPageError, FullPageSpinner } from '@/components/shell/status-screens';
import { UserMenu } from '@/components/shell/user-menu';
import { SubscriptionNotice } from '@/components/tenant/subscription/subscription-notice';
import { CertificateNotice } from '@/components/tenant/certificates/certificate-notice';
import { NoAccess } from '@/components/tenant/no-access';
import { OrgSwitcher } from '@/components/tenant/org-switcher';
import { TenantSessionProvider, useMeQuery } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';
import { currentPath, withNext } from '@/lib/safe-next';
import {
  CERTIFICATE_PATH,
  CERTIFICATION_PATH,
  CONTINGENCY_PATH,
  CUSTOMERS_PATH,
  DOCUMENTS_PATH,
  INTEGRATIONS_PATH,
  PARTNER_ORGANIZATIONS_PATH,
  RECEIVED_PATH,
  SEQUENCES_PATH,
  SETTINGS_PATH,
  SUBSCRIPTION_PATH,
  USERS_PATH,
} from '@/lib/tenant-routes';
import { useLoginRedirect, useSignOut } from '@/lib/use-session';
import { useSubmit } from '@/lib/use-submit';

/** Where the picker lives; the shell sends users there when the session acts for no Organization. */
export const PICKER_PATH = '/seleccionar-organizacion';

/**
 * The dashboard's signed-in frame. Loads `GET /api/me`, then:
 * - no session → the login page, coming back here afterwards;
 * - several Organizations and none chosen → the picker, coming back here afterwards;
 * - no Organization at all → an explanation;
 * - otherwise the shell, its navigation filtered by the active membership's permissions.
 */
export function TenantShell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const router = useRouter();
  const me = useMeQuery();
  const signingIn = useLoginRedirect(me.error);
  const signOut = useSubmit(useSignOut(api.logout));

  const mustPick = !!me.data && !me.data.activeOrganization && me.data.organizations.length > 0;
  useEffect(() => {
    if (mustPick) router.replace(withNext(PICKER_PATH, currentPath()));
  }, [mustPick, router]);

  if (me.error && !signingIn) {
    return <FullPageError error={me.error} onRetry={() => void me.refetch()} />;
  }
  if (!me.data || signingIn || mustPick) return <FullPageSpinner />;

  const organization = me.data.activeOrganization;
  if (!organization) return <NoAccess />;

  const nav: (NavItem & { visible: boolean })[] = [
    { href: '/', label: t('tenant.nav.home'), icon: House, visible: true },
    {
      href: DOCUMENTS_PATH,
      label: t('tenant.nav.documents'),
      icon: FileText,
      visible: organization.permissions.includes('billing.invoices.view'),
    },
    {
      href: RECEIVED_PATH,
      label: t('tenant.nav.received'),
      icon: Inbox,
      visible: organization.permissions.includes('billing.received.view'),
    },
    {
      href: CUSTOMERS_PATH,
      label: t('tenant.nav.customers'),
      icon: Users,
      visible: organization.permissions.includes('billing.customers.manage'),
    },
    {
      href: SEQUENCES_PATH,
      label: t('tenant.nav.sequences'),
      icon: ListOrdered,
      visible: organization.permissions.includes('billing.sequences.manage'),
    },
    {
      href: CERTIFICATE_PATH,
      label: t('tenant.nav.certificate'),
      icon: FileKey,
      visible: organization.permissions.includes('billing.certificates.manage'),
    },
    {
      href: CERTIFICATION_PATH,
      label: t('tenant.nav.certification'),
      icon: BadgeCheck,
      visible: organization.permissions.includes('billing.certification.manage'),
    },
    {
      href: CONTINGENCY_PATH,
      label: t('tenant.nav.contingency'),
      icon: ShieldAlert,
      visible: organization.permissions.includes('billing.contingency.manage'),
    },
    {
      href: INTEGRATIONS_PATH,
      label: t('tenant.nav.integrations'),
      icon: Plug,
      visible: organization.permissions.includes('billing.api.manage') && organization.apiAccess,
    },
    {
      href: USERS_PATH,
      label: t('tenant.nav.users'),
      icon: UserCog,
      visible: organization.permissions.includes('billing.users'),
    },
    {
      href: PARTNER_ORGANIZATIONS_PATH,
      label: t('tenant.nav.partnerOrganizations'),
      icon: Building2,
      visible:
        organization.isPartner && organization.permissions.includes('billing.subscription.manage'),
    },
    {
      href: SUBSCRIPTION_PATH,
      label: t('tenant.nav.subscription'),
      icon: CreditCard,
      visible: organization.permissions.includes('billing.subscription.manage'),
    },
    {
      href: SETTINGS_PATH,
      label: t('tenant.nav.settings'),
      icon: Settings,
      visible: organization.permissions.includes('billing.settings.manage'),
    },
    {
      href: '/roles',
      label: t('tenant.nav.roles'),
      icon: KeyRound,
      visible: organization.permissions.includes('billing.roles'),
    },
    { href: '/seguridad', label: t('tenant.nav.security'), icon: ShieldCheck, visible: true },
  ];

  return (
    <TenantSessionProvider value={{ me: me.data, organization }}>
      <AppShell
        surfaceLabel={t('shell.surface.tenant')}
        nav={nav.filter((item) => item.visible)}
        topBarStart={<OrgSwitcher />}
        topBarEnd={
          <>
            <LanguageSwitcher />
            <UserMenu
              name={me.data.user.name}
              email={me.data.user.email}
              onSignOut={() => void signOut.submit()}
            />
          </>
        }
      >
        <FormError error={signOut.error} />
        <CertificateNotice />
        <SubscriptionNotice />
        {children}
      </AppShell>
    </TenantSessionProvider>
  );
}
