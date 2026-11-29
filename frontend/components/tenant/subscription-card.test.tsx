/** @vitest-environment jsdom */
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardHome } from '@/components/tenant/dashboard-home';
import { stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';

afterEach(() => {
  vi.unstubAllGlobals();
});

const subscription = (billedBy: 'billingsoft' | 'partner') => ({
  plan: 'essential',
  billingInterval: 'monthly',
  status: 'active',
  prepaid: false,
  term: null,
  termsAccepted: true,
  priceChange: null,
  billedBy,
  charge: { price: 475, discountAmount: 0, total: 475 },
  recommendation: null,
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  nextChargeOn: null,
  users: { used: 1, limit: 1 },
  transactions: {
    used: 310,
    included: 300,
    extra: 10,
    overageUnitPrice: 4.75,
    overageAmount: 47.5,
    packs: 0,
  },
});

const routes = (billedBy: 'billingsoft' | 'partner') => ({
  '/api/subscription': { status: 200, body: { subscription: subscription(billedBy) } },
  '/api/dashboard': { status: 200, body: { dgii: { environment: 'testecf' } } },
  '/api/onboarding': { status: 404 },
});

describe('the home’s plan and usage card', () => {
  it('shows an Organization its plan, what it used and what the extra cost', async () => {
    stubApi(routes('billingsoft'));
    renderAsTenantPage(<DashboardHome />);

    expect(await screen.findByText('310 de 300')).toBeDefined();
    expect(screen.getByText(/10 transacciones adicionales: RD\$47\.50/)).toBeDefined();
  });

  it('shows no amounts to an Organization whose partner charges for the plan', async () => {
    stubApi(routes('partner'));
    renderAsTenantPage(<DashboardHome />);

    expect(await screen.findByText('310 de 300')).toBeDefined();
    expect(screen.queryByText(/RD\$47/)).toBeNull();
    expect(screen.getByText(/BillingSoft no le factura/)).toBeDefined();
  });

  it('is for those who manage the settings, and asks nothing of the API of anyone else', async () => {
    const fetchMock = stubApi(routes('billingsoft'));
    const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url);
    renderAsTenantPage(<DashboardHome />, ['billing.invoices.view']);

    await vi.waitFor(() => expect(requestedUrls()).toContain('/api/dashboard'));
    expect(requestedUrls()).not.toContain('/api/subscription');
    expect(screen.queryByText('Plan y uso')).toBeNull();
  });
});
