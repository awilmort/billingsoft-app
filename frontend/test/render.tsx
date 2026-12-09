import type { Permission } from '@billingsoft/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement, ReactNode } from 'react';
import { TenantSessionProvider } from '@/components/tenant/tenant-session';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { meBody, type DocumentDefaults } from './fixtures';

const MESSAGES = { es, en } as const;

/**
 * Renders `ui` the way the app does: inside the translations (Spanish unless `locale` says
 * otherwise) and a fresh query cache that never retries, so failures show at once.
 */
export function renderWithProviders(ui: ReactElement, { locale = 'es' as 'es' | 'en' } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { ...view, queryClient };
}

/**
 * Renders `ui` as a dashboard page sees it, for a session granting `permissions` (every one, as the
 * API expands the master permission, unless given).
 */
export function renderAsTenantPage(
  ui: ReactNode,
  permissions?: Permission[],
  documentDefaults?: DocumentDefaults,
) {
  const me = meBody({ permissions, documentDefaults });
  return renderWithProviders(
    <TenantSessionProvider value={{ me, organization: me.activeOrganization! }}>
      {ui}
    </TenantSessionProvider>,
  );
}
