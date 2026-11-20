/** @vitest-environment jsdom */
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BillingPage } from './billing-page';
import { BILLING_API, CHARGE, OVERVIEW, pageOf } from './fixtures';

const router = { push: vi.fn(), replace: vi.fn() };
let tab: string | null = null;
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/facturacion',
  useSearchParams: () => ({ get: (key: string) => (key === 'tab' ? tab : null) }),
}));

beforeEach(() => {
  router.push.mockReset();
  tab = null;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const routes = (overview = OVERVIEW) => ({
  [`${BILLING_API}/overview`]: { status: 200, body: overview },
  [`${BILLING_API}/charges?page=1`]: { status: 200, body: pageOf([CHARGE]) },
  [`${BILLING_API}/payments?page=1`]: { status: 200, body: pageOf([]) },
});

describe('BillingPage', () => {
  it('shows how collection is going: what is owed, what is overdue and what came in', async () => {
    stubApi(routes());
    renderWithProviders(<BillingPage />);

    // Within the figures: the charges below show the same amounts.
    const figures = within((await screen.findByText('Por cobrar')).closest('dl')!);
    expect(figures.getByText('RD$1,888')).toBeDefined();
    expect(figures.getByText('2 cobros abiertos')).toBeDefined();
    expect(figures.getByText('RD$944')).toBeDefined();
    expect(figures.getByText('1 cobro vencido')).toBeDefined();
    expect(figures.getByText('RD$500')).toBeDefined();
    expect(figures.getByText(/noviembre de 2026 · 3 pagos/)).toBeDefined();
    // Nothing is wrong, so nothing is flagged.
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('opens on the charges, and offers the other five sections as tabs', async () => {
    stubApi(routes());
    renderWithProviders(<BillingPage />);

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((item) => item.textContent)).toEqual([
      'Cobros',
      'Pagos',
      'Organizaciones',
      'Planes y precios',
      'Configuración',
      'Diagnóstico',
    ]);
    expect(screen.getByRole('tab', { name: 'Cobros' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('COB-000001')).toBeDefined();
  });

  it('goes to a tab by its address, so a link opens it and the back button returns', async () => {
    stubApi(routes());
    renderWithProviders(<BillingPage />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Pagos' }));

    expect(router.push).toHaveBeenCalledWith('/facturacion?tab=payments');
  });

  it('shows the tab the address names, and the charges for one that does not exist', async () => {
    tab = 'payments';
    stubApi(routes());
    const { unmount } = renderWithProviders(<BillingPage />);
    expect((await screen.findByRole('tab', { name: 'Pagos' })).getAttribute('aria-selected')).toBe(
      'true',
    );
    unmount();

    tab = 'inventado';
    renderWithProviders(<BillingPage />);
    expect((await screen.findByRole('tab', { name: 'Cobros' })).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('names the panel by its tab, for screen readers', async () => {
    stubApi(routes());
    renderWithProviders(<BillingPage />);

    const panel = await screen.findByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe('billing-tab-charges');
  });

  it('warns when BillingSoft cannot issue e-CF yet, with a way to the settings', async () => {
    stubApi(
      routes({
        ...OVERVIEW,
        issuer: { state: 'not_production', rnc: '131000099', organization: null },
      }),
    );
    renderWithProviders(<BillingPage />);

    expect(await screen.findByText(/no está lista/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Ver configuración' }));
    expect(router.push).toHaveBeenCalledWith('/facturacion?tab=settings');
  });

  it('warns of payments without an e-CF and of e-CF DGII rejected, and sends to the payments', async () => {
    stubApi(routes({ ...OVERVIEW, ecf: { notIssued: 2, needAttention: 1 } }));
    renderWithProviders(<BillingPage />);

    expect(await screen.findByText('Hay 2 pagos sin e-CF.')).toBeDefined();
    expect(screen.getByText('1 e-CF fue rechazado o no se ha confirmado.')).toBeDefined();
    fireEvent.click(screen.getAllByRole('button', { name: 'Revisar' })[0]!);
    expect(router.push).toHaveBeenCalledWith('/facturacion?tab=payments');
    // The figure that adds both up.
    expect(screen.getByText('3')).toBeDefined();
  });

  it('says why the overview cannot be read, and still shows the tabs', async () => {
    stubApi({ ...routes(), [`${BILLING_API}/overview`]: { status: 503 } });
    renderWithProviders(<BillingPage />);

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getAllByRole('tab')).toHaveLength(6);
  });
});
