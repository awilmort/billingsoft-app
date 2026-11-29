/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BillingPage } from './billing-page';
import { BILLING_API, CHARGE, OVERVIEW, PAYMENT, pageOf } from './fixtures';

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

const REQUESTS = {
  requests: [
    {
      kind: 'custom_plan',
      organization: { id: 'o1', razonSocial: 'Panadería La Esquina', rnc: '131000301' },
      requestedAt: '2026-11-20T15:00:00.000Z',
      transactions: 35_000,
    },
    {
      kind: 'cancellation',
      organization: { id: 'o2', razonSocial: 'Hotel Ejemplo SRL', rnc: '131000302' },
      requestedAt: '2026-11-21T15:00:00.000Z',
    },
  ],
};

const TRANSFER_REQUEST = {
  kind: 'transfer',
  organization: { id: 'o3', razonSocial: 'Colmado Doña Ana', rnc: '131000303' },
  requestedAt: '2026-11-22T15:00:00.000Z',
  transfer: {
    id: 't1',
    amount: 944,
    charge: { id: 'c9', number: 'COB-000009', dueDate: '2026-11-23' },
  },
};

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

  it('opens on the charges, and offers the other six sections as tabs', async () => {
    stubApi(routes());
    renderWithProviders(<BillingPage />);

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((item) => item.textContent)).toEqual([
      'Cobros',
      'Pagos',
      'Solicitudes',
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
    expect(screen.getAllByRole('tab')).toHaveLength(7);
  });

  it('says when requests are waiting, and goes to them', async () => {
    stubApi({
      ...routes({ ...OVERVIEW, requests: 2 }),
      [`${BILLING_API}/requests`]: { status: 200, body: REQUESTS },
    });
    renderWithProviders(<BillingPage />);

    expect(await screen.findByText(/Hay 2 solicitudes esperando respuesta/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Ver solicitudes' }));

    expect(router.push).toHaveBeenCalledWith('/facturacion?tab=requests');
  });

  it('lists what Organizations asked for, oldest first, each opening the Organization to answer it', async () => {
    tab = 'requests';
    stubApi({
      ...routes({ ...OVERVIEW, requests: 2 }),
      [`${BILLING_API}/requests`]: { status: 200, body: REQUESTS },
    });
    renderWithProviders(<BillingPage />);

    expect(await screen.findByText('Panadería La Esquina')).toBeDefined();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Panadería La Esquina')).toBeDefined();
    expect(
      within(rows[0]!).getByText(/Plan personalizado de 35[.,]000 transacciones al mes/),
    ).toBeDefined();
    expect(within(rows[1]!).getByText('Cancelar su plan')).toBeDefined();
    expect(
      within(rows[0]!).getByRole('link', { name: 'Responder' }).getAttribute('href'),
    ).toContain('/o1');
  });

  it('says so when nothing is waiting', async () => {
    tab = 'requests';
    stubApi({ ...routes(), [`${BILLING_API}/requests`]: { status: 200, body: { requests: [] } } });
    renderWithProviders(<BillingPage />);

    expect(await screen.findByText('No hay solicitudes esperando respuesta.')).toBeDefined();
  });

  describe('a transfer to confirm', () => {
    const show = () => {
      tab = 'requests';
      return stubApi({
        ...routes({ ...OVERVIEW, requests: 1 }),
        [`${BILLING_API}/requests`]: { status: 200, body: { requests: [TRANSFER_REQUEST] } },
        [`POST ${BILLING_API}/transfers/t1/approve`]: {
          status: 200,
          body: { payment: PAYMENT, charge: CHARGE },
        },
        [`POST ${BILLING_API}/transfers/t1/reject`]: { status: 204, body: null },
      });
    };

    it('shows the amount, the charge and its due date, with what to do about it', async () => {
      show();
      renderWithProviders(<BillingPage />);

      const row = within((await screen.findByText('Colmado Doña Ana')).closest('tr')!);
      expect(
        row.getByText(
          /Transferencia de RD\$944 para el cobro COB-000009, que vence el 23\/11\/2026/,
        ),
      ).toBeDefined();
      expect(row.getByRole('button', { name: 'Confirmar' })).toBeDefined();
      expect(row.getByRole('button', { name: 'Rechazar' })).toBeDefined();
      expect(row.getByRole('link', { name: 'Abrir organización' }).getAttribute('href')).toContain(
        '/o3',
      );
    });

    it('records the payment when it is found in the bank: the reference is what it needs', async () => {
      const fetchMock = show();
      renderWithProviders(<BillingPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(/dice haber transferido RD\$944 para el cobro COB-000009/),
      ).toBeDefined();
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Confirmar y registrar el pago' }),
      );
      expect(await within(dialog).findByText('Indique la referencia.')).toBeDefined();
      expect(requestsMade(fetchMock)).not.toContain(`POST ${BILLING_API}/transfers/t1/approve`);

      fireEvent.change(within(dialog).getByLabelText(/Referencia del banco/), {
        target: { value: 'TRF-889123' },
      });
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Confirmar y registrar el pago' }),
      );

      await waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/transfers/t1/approve`),
      );
      const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/transfers/t1/approve`);
      expect(sentBody(fetchMock, index)).toMatchObject({ reference: 'TRF-889123' });
    });

    it('rejects it with the reason the customer is told', async () => {
      const fetchMock = show();
      renderWithProviders(<BillingPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Rechazar' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText(/Motivo/), {
        target: { value: 'No llegó a la cuenta.' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Rechazar' }));

      await waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/transfers/t1/reject`),
      );
      const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/transfers/t1/reject`);
      expect(sentBody(fetchMock, index)).toEqual({ reason: 'No llegó a la cuenta.' });
    });

    it('needs a reason to reject, and sends nothing without it', async () => {
      const fetchMock = show();
      renderWithProviders(<BillingPage />);

      fireEvent.click(await screen.findByRole('button', { name: 'Rechazar' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Rechazar' }));

      expect(await within(dialog).findByText('Indique el motivo.')).toBeDefined();
      expect(requestsMade(fetchMock)).not.toContain(`POST ${BILLING_API}/transfers/t1/reject`);
    });
  });
});
