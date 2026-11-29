/** @vitest-environment jsdom */
import type { OwnChargesResponse, PaymentMethodResponse, Subscription } from '@billingsoft/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { CardCollection } from './card-collection';
import { OwnCharges } from './own-charges';

let query = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(query) }));
const goTo = vi.fn();
vi.mock('@/lib/navigate', () => ({ goTo: (url: string) => goTo(url) }));

beforeEach(() => {
  query = '';
  goTo.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const METHOD = '/api/subscription/payment-method';
const status = (body: Partial<PaymentMethodResponse>) => ({
  status: 200,
  body: { enabled: true, ineligible: null, mandate: null, ...body },
});
const MANDATE: NonNullable<PaymentMethodResponse['mandate']> = {
  status: 'active',
  billingInterval: 'monthly',
  amount: 944,
  since: '2026-11-13T15:00:00.000Z',
};

const SUBSCRIPTION: Subscription = {
  plan: 'pro',
  billingInterval: 'monthly',
  status: 'active',
  prepaid: true,
  term: {
    start: '2026-11-13T04:00:00.000Z',
    end: '2026-12-13T04:00:00.000Z',
    periodMonths: 1,
  },
  termsAccepted: true,
  priceChange: null,
  billedBy: 'billingsoft',
  charge: { price: 800, discountAmount: 0, total: 800 },
  recommendation: null,
  period: { start: '2026-11-13T04:00:00.000Z', end: '2026-12-13T04:00:00.000Z' },
  nextChargeOn: null,
  users: { used: 1, limit: 3 },
  transactions: {
    used: 10,
    included: 1000,
    extra: 0,
    overageUnitPrice: 2.4,
    overageAmount: 0,
    packs: 0,
  },
};

describe('CardCollection', () => {
  it.each([
    ['HandyPay is off', status({ enabled: false })],
    ['it is a partner’s customer', status({ ineligible: 'partner_customer' })],
    ['its plan is custom', status({ ineligible: 'custom' })],
    ['it is BillingSoft’s own', status({ ineligible: 'issuer' })],
  ])('is not shown when %s', async (_case, answer) => {
    const fetchMock = stubApi({ [METHOD]: answer });
    const { container } = renderAsTenantPage(<CardCollection subscription={SUBSCRIPTION} />);

    await waitFor(() => expect(requestsMade(fetchMock)).toContain(`GET ${METHOD}`));
    await waitFor(() => expect(fetchMock.mock.results[0]).toBeDefined());
    expect(container.textContent).toBe('');
  });

  it('sends nobody to enter a card by itself: subscribing is choosing a plan', async () => {
    stubApi({ [METHOD]: status({}) });
    renderAsTenantPage(<CardCollection subscription={{ ...SUBSCRIPTION, term: null }} />);

    expect(await screen.findByText(/Elija un plan arriba para empezar/)).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the active card’s amount, when it is charged next, and opens the processor’s page to update it', async () => {
    stubApi({
      [METHOD]: status({ mandate: MANDATE }),
      [`POST ${METHOD}/portal`]: { status: 200, body: { url: 'https://pay.example/portal' } },
    });
    renderAsTenantPage(<CardCollection subscription={SUBSCRIPTION} />);

    expect(await screen.findByText('Activo')).toBeDefined();
    expect(screen.getByText(/RD\$944/)).toBeDefined();
    expect(screen.getByText(/por mes/)).toBeDefined();
    expect(screen.getByText('Próximo cobro')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar tarjeta' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.example/portal'));
  });

  it('warns of a card that could not be charged, without saying nothing is at stake', async () => {
    stubApi({
      [METHOD]: status({
        mandate: { ...MANDATE, status: 'past_due', pastDueSince: '2026-11-10T15:00:00.000Z' },
      }),
    });
    renderAsTenantPage(<CardCollection subscription={SUBSCRIPTION} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No pudimos cobrar');
    expect(alert.textContent).not.toContain('no se interrumpe');
  });

  it('removes the card only after the Organization confirms, saying the subscription goes on and how it will pay', async () => {
    let removed = false;
    const fetchMock = stubApi({
      [METHOD]: () => status({ mandate: removed ? null : MANDATE }),
      '/api/subscription': { status: 200, body: { subscription: SUBSCRIPTION } },
      [`DELETE ${METHOD}`]: () => {
        removed = true;
        return { status: 204 };
      },
    });
    renderAsTenantPage(<CardCollection subscription={SUBSCRIPTION} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Quitar cobro automático' }));
    expect(screen.getByText(/su suscripción sigue/)).toBeDefined();
    expect(screen.getByText(/enlace que le enviaremos/)).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain(`DELETE ${METHOD}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Sí, quitarlo' }));

    expect(await screen.findByText(/No tiene cobro automático/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Activar el cobro automático' })).toBeDefined();
  });

  it('waits for the processor’s confirmation when it comes back from entering a card, instead of a stale state', async () => {
    query = 'tarjeta=ok';
    stubApi({ [METHOD]: status({ mandate: { ...MANDATE, status: 'pending' } }) });
    renderAsTenantPage(<CardCollection subscription={SUBSCRIPTION} />);

    expect((await screen.findByRole('status')).textContent).toContain('Confirmando');
  });
});

describe('OwnCharges', () => {
  const CHARGES: OwnChargesResponse = {
    enabled: true,
    transferAvailable: false,
    charges: [
      {
        id: 'c2',
        number: 'COB-000002',
        kind: 'monthly',
        period: '2026-10',
        total: 944,
        balance: 944,
        status: 'open',
        dueDate: '2026-11-10',
        overdue: true,
      },
      {
        id: 'c1',
        number: 'COB-000001',
        kind: 'subscription',
        period: '2026-09',
        total: 944,
        balance: 0,
        status: 'paid',
        dueDate: '2026-10-10',
        overdue: false,
      },
    ],
  };

  it('lists the charges, and offers to pay by card only what is owed', async () => {
    stubApi({
      '/api/subscription/charges': { status: 200, body: CHARGES },
      'POST /api/subscription/charges/c2/pay': {
        status: 200,
        body: { url: 'https://pay.example/cs_7' },
      },
    });
    renderAsTenantPage(<OwnCharges />);

    expect(await screen.findByText(/COB-000002/)).toBeDefined();
    expect(screen.getByText('Vencido')).toBeDefined();
    expect(screen.getAllByRole('button', { name: 'Pagar con tarjeta' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Pagar con tarjeta' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.example/cs_7'));
  });

  it('keeps a refunded charge on the list as refunded: not gone, and not something to pay', async () => {
    stubApi({
      '/api/subscription/charges': {
        status: 200,
        body: {
          enabled: true,
          transferAvailable: true,
          charges: [
            {
              id: 'c9',
              number: 'COB-000006',
              kind: 'pack',
              period: '2026-11',
              total: 175.08,
              balance: 0,
              status: 'refunded',
              dueDate: '2026-11-17',
              overdue: false,
            },
          ],
        },
      },
    });
    renderAsTenantPage(<OwnCharges />);

    expect(await screen.findByText(/COB-000006/)).toBeDefined();
    expect(screen.getByText('Reembolsado')).toBeDefined();
    expect(screen.getByText(/Se le devolvió este pago/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Pagar con tarjeta' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ya pagué por transferencia' })).toBeNull();
    expect(screen.queryByText('Por pagar')).toBeNull();
  });

  it('shows no pay button where cards are off', async () => {
    stubApi({ '/api/subscription/charges': { status: 200, body: { ...CHARGES, enabled: false } } });
    renderAsTenantPage(<OwnCharges />);

    await screen.findByText(/COB-000002/);
    expect(screen.queryByRole('button', { name: 'Pagar con tarjeta' })).toBeNull();
  });

  it('thanks the Organization after it pays, while the confirmation arrives', async () => {
    query = 'pago=ok';
    stubApi({ '/api/subscription/charges': { status: 200, body: CHARGES } });
    renderAsTenantPage(<OwnCharges />);

    expect(await screen.findByText(/Estamos confirmando su pago/)).toBeDefined();
  });
});

describe('OwnCharges, paying by transfer', () => {
  const OWED = {
    id: 'c2',
    number: 'COB-000002',
    kind: 'monthly' as const,
    period: '2026-11',
    total: 944,
    balance: 944,
    status: 'open' as const,
    dueDate: '2026-11-23',
    overdue: false,
  };
  const charges = (body: Partial<OwnChargesResponse>, ...list: OwnChargesResponse['charges']) => ({
    status: 200,
    body: { enabled: false, transferAvailable: true, charges: list, ...body },
  });
  const INSTRUCTIONS = {
    '/api/subscription/transfer': {
      status: 200,
      body: {
        available: true,
        instructions: 'Banco Popular, cuenta 123456',
        receiptPhone: '809-555-0100',
      },
    },
  };

  it('offers to report a transfer for what is owed, and shows where to send it and the receipt', async () => {
    const fetchMock = stubApi({
      '/api/subscription/charges': charges({}, OWED),
      ...INSTRUCTIONS,
      'POST /api/subscription/charges/c2/transfer': {
        status: 201,
        body: { transfer: { status: 'pending', requestedAt: '2026-11-14T12:00:00.000Z' } },
      },
    });
    renderAsTenantPage(<OwnCharges />);

    fireEvent.click(await screen.findByRole('button', { name: 'Ya pagué por transferencia' }));

    expect(await screen.findByText('Banco Popular, cuenta 123456')).toBeDefined();
    expect(
      screen.getByText(/Envíe el comprobante de la transferencia al 809-555-0100/),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Listo, ya transferí' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/subscription/charges/c2/transfer'),
    );
  });

  it('says a reported transfer is under review, and offers nothing more for that charge', async () => {
    stubApi({
      '/api/subscription/charges': charges(
        {},
        { ...OWED, transfer: { status: 'pending', requestedAt: '2026-11-14T12:00:00.000Z' } },
      ),
    });
    renderAsTenantPage(<OwnCharges />);

    expect(await screen.findByText('Transferencia en revisión')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Ya pagué por transferencia' })).toBeNull();
  });

  it('says why a transfer was rejected, and lets it be reported again', async () => {
    stubApi({
      '/api/subscription/charges': charges(
        {},
        {
          ...OWED,
          transfer: {
            status: 'rejected',
            requestedAt: '2026-11-14T12:00:00.000Z',
            reason: 'No llegó a la cuenta.',
          },
        },
      ),
    });
    renderAsTenantPage(<OwnCharges />);

    expect((await screen.findByRole('alert')).textContent).toContain('No llegó a la cuenta.');
    expect(screen.getByRole('button', { name: 'Ya pagué por transferencia' })).toBeDefined();
  });

  it('is not offered where the settings do not say where to pay, nor for a charge paid by card', async () => {
    stubApi({
      '/api/subscription/charges': charges({ transferAvailable: false }, OWED, {
        ...OWED,
        id: 'c3',
        number: 'COB-000003',
        kind: 'subscription',
      }),
    });
    renderAsTenantPage(<OwnCharges />);

    await screen.findByText(/COB-000002/);
    expect(screen.queryByRole('button', { name: 'Ya pagué por transferencia' })).toBeNull();
  });

  it('does not offer a card charge to be paid by transfer even where transfers are on', async () => {
    stubApi({
      '/api/subscription/charges': charges(
        {},
        { ...OWED, id: 'c3', number: 'COB-000003', kind: 'subscription' },
      ),
    });
    renderAsTenantPage(<OwnCharges />);

    await screen.findByText(/COB-000003/);
    expect(screen.queryByRole('button', { name: 'Ya pagué por transferencia' })).toBeNull();
  });

  it('names a partner’s prorated charge for what it is', async () => {
    stubApi({ '/api/subscription/charges': charges({}, { ...OWED, kind: 'proration' }) });
    renderAsTenantPage(<OwnCharges />);

    expect(await screen.findByText(/Clientes agregados \(prorrateo\)/)).toBeDefined();
  });
});
