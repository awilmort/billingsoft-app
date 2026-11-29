'use client';

import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { ChargesTab } from '@/components/platform/billing/charges-tab';
import { DiagnosticsTab } from '@/components/platform/billing/diagnostics-tab';
import { OrganizationsTab } from '@/components/platform/billing/organizations-tab';
import { OverviewCards, type BillingTab } from '@/components/platform/billing/overview-cards';
import { PaymentsTab } from '@/components/platform/billing/payments-tab';
import { PlansTab } from '@/components/platform/billing/plans-tab';
import { RequestsTab } from '@/components/platform/billing/requests-tab';
import { SettingsTab } from '@/components/platform/billing/settings-tab';
import { BILLING_QUERY_KEY } from '@/components/platform/billing/billing-ui';
import { platformApi } from '@/lib/api';
import { cn } from '@/lib/utils';

export const BILLING_TABS: readonly BillingTab[] = [
  'charges',
  'payments',
  'requests',
  'organizations',
  'plans',
  'settings',
  'diagnostics',
];

/**
 * The console's Billing section: how BillingSoft charges its Organizations. The overview says how
 * collection is going; the tabs are the charges, the payments (recording one issues its e-CF), the
 * Organizations' billing, the price list and the settings. The tab is in the address, so a link
 * opens it and the back button goes back to the last.
 */
export function BillingPage() {
  const t = useTranslations('platform.billing');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get('tab') as BillingTab | null;
  const tab: BillingTab = requested && BILLING_TABS.includes(requested) ? requested : 'charges';
  const overview = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'overview'],
    queryFn: platformApi.billingOverview,
  });

  const go = (next: BillingTab) => router.push(`${pathname}?tab=${next}`);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>

      {overview.data ? (
        <OverviewCards overview={overview.data} onNavigate={go} />
      ) : (
        overview.isError && <FormError error={overview.error} />
      )}

      <div role="tablist" aria-label={t('title')} className="flex gap-1 overflow-x-auto border-b">
        {BILLING_TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`billing-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`billing-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => go(key)}
            className={cn(
              'h-11 shrink-0 border-b-2 px-4 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              tab === key
                ? 'border-primary text-primary-deep'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t(`tabs.${key}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`billing-panel-${tab}`} aria-labelledby={`billing-tab-${tab}`}>
        {tab === 'charges' && <ChargesTab issuerReady={overview.data?.issuer.state === 'ready'} />}
        {tab === 'payments' && <PaymentsTab />}
        {tab === 'requests' && <RequestsTab />}
        {tab === 'organizations' && <OrganizationsTab />}
        {tab === 'plans' && <PlansTab />}
        {tab === 'settings' && <SettingsTab />}
        {tab === 'diagnostics' && <DiagnosticsTab />}
      </div>
    </div>
  );
}
