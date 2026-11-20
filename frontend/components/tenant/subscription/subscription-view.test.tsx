/** @vitest-environment jsdom */
import { planCatalog, type Subscription } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequireApiAccess } from '@/components/tenant/can';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { meBody } from '@/test/fixtures';
import { renderAsTenantPage, renderWithProviders } from '@/test/render';
import { TenantSessionProvider } from '../tenant-session';
import { SubscriptionView } from './subscription-view';

// The page reads what HandyPay's pages sent the Organization back with (`?tarjeta=ok`).
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const SUBSCRIPTION: Subscription = {
  plan: 'pro',
  billingInterval: 'monthly',
  status: 'active',
  billedBy: 'billingsoft',
  prepaid: false,
  term: null,
  termsAccepted: true,
  priceChange: null,
  charge: { price: 800, discountAmount: 0, total: 800 },
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  users: { used: 2, limit: 3 },
  transactions: {
    used: 100,
    included: 1000,
    extra: 0,
    overageUnitPrice: 2.4,
    overageAmount: 0,
    packs: 0,
  },
};

const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

const show = (subscription = SUBSCRIPTION, extra: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    '/api/subscription': { status: 200, body: { subscription } },
    '/api/public/plans': { status: 200, body: planCatalog() },
    // Card payments are off unless a test turns them on.
    '/api/subscription/payment-method': {
      status: 200,
      body: { enabled: false, ineligible: null, mandate: null },
    },
    '/api/subscription/charges': { status: 200, body: { enabled: false, charges: [] } },
    ...extra,
  });
  renderAsTenantPage(<SubscriptionView />);
  return fetchMock;
};

describe('SubscriptionView', () => {
  it('shows the plan and its usage, the plans to choose from, and its charges', async () => {
    show();

    expect(await screen.findByText('Plan Pro · pago mensual')).toBeDefined();
    expect(screen.getByText('100 de 1000')).toBeDefined();
    expect(within(card('Esencial')).getByText('RD$475')).toBeDefined();
    expect(within(card('Pro')).getByText('Plan actual')).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,500')).toBeDefined();
    expect(within(card('Max')).getByText('Transacción adicional: RD$1.50')).toBeDefined();
    expect(await screen.findByText(/Todavía no tiene cobros/)).toBeDefined();
    // With card payments off, nothing about cards is shown.
    expect(screen.queryByText('Cobro automático con tarjeta')).toBeNull();
  });

  it('offers the prices published now: an operator’s edit shows on the cards, and the extra price follows', async () => {
    show(SUBSCRIPTION, {
      '/api/public/plans': {
        status: 200,
        body: planCatalog({ essential: 500, pro: 1000, max: 2000, partner: 2500 }),
      },
    });

    expect(await screen.findByText('RD$500')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$1,000')).toBeDefined();
    expect(within(card('Max')).getByText('RD$2,000')).toBeDefined();
    // Three times what one of its own transactions costs, at the new price: 1000 × 3 / 1000.
    expect(within(card('Pro')).getByText('Transacción adicional: RD$3')).toBeDefined();
  });

  it('shows which plans include the API, so the choice is informed: Pro and Max do, Esencial does not', async () => {
    show();

    await screen.findByText('Plan Pro · pago mensual');
    expect(within(card('Esencial')).queryByText('API REST y webhooks')).toBeNull();
    expect(within(card('Pro')).getByText('API REST y webhooks')).toBeDefined();
    expect(within(card('Max')).getByText('API REST y webhooks')).toBeDefined();
  });

  it('changes the plan at once, keeping the billing period chosen, and shows the new one', async () => {
    const fetchMock = show(SUBSCRIPTION, {
      'PATCH /api/subscription': {
        status: 200,
        body: {
          subscription: {
            ...SUBSCRIPTION,
            plan: 'max',
            users: { used: 2, limit: 5 },
            transactions: { ...SUBSCRIPTION.transactions, included: 3000 },
          },
        },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Elegir Max' }));

    expect((await screen.findByRole('status')).textContent).toBe(
      'Listo: su suscripción se actualizó.',
    );
    const index = requestsMade(fetchMock).indexOf('PATCH /api/subscription');
    expect(sentBody(fetchMock, index)).toEqual({ plan: 'max', billingInterval: 'monthly' });
    expect(screen.getByText('100 de 3000')).toBeDefined();
    expect(within(card('Max')).getByText('Plan actual')).toBeDefined();
  });

  it('switches to annual payment: prices per month and per year, and the change for the current plan', async () => {
    const fetchMock = show(SUBSCRIPTION, {
      'PATCH /api/subscription': {
        status: 200,
        body: { subscription: { ...SUBSCRIPTION, billingInterval: 'annual' } },
      },
    });
    await screen.findByText('Plan Pro · pago mensual');

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));

    expect(within(card('Esencial')).getByText('RD$427.50')).toBeDefined();
    expect(within(card('Pro')).getByText(/RD\$8,640 al año/)).toBeDefined();
    fireEvent.click(within(card('Pro')).getByRole('button', { name: 'Cambiar al pago anual' }));

    await screen.findByRole('status');
    const index = requestsMade(fetchMock).indexOf('PATCH /api/subscription');
    expect(sentBody(fetchMock, index)).toEqual({ plan: 'pro', billingInterval: 'annual' });
    expect(screen.getByText('Plan Pro · pago anual')).toBeDefined();
  });

  it('cannot re-choose the plan it is on, at the period it pays', async () => {
    show();

    const current = await screen.findByRole('button', { name: 'Es su plan' });
    expect((current as HTMLButtonElement).disabled).toBe(true);
  });

  it('says why a change was refused, and keeps the plan', async () => {
    show(SUBSCRIPTION, {
      'PATCH /api/subscription': {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message:
              'Tiene 3 usuarios activos y ese plan incluye 1. Desactive usuarios antes de cambiar.',
          },
        },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Elegir Esencial' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Desactive usuarios');
    expect(within(card('Pro')).getByText('Plan actual')).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers no choice to an Organization whose plan its partner manages', async () => {
    show({ ...SUBSCRIPTION, billedBy: 'partner' });

    expect((await screen.findAllByText(/Su plan lo gestiona su proveedor/)).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole('button', { name: 'Cancelar suscripción' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: /Elegir/ })).toBeNull();
  });

  it('shows a partner what it owes, besides its plan', async () => {
    const statement = {
      currency: 'DOP',
      period: SUBSCRIPTION.period,
      platform: {
        plan: 'partner',
        billingInterval: 'monthly',
        charge: { price: 1500, discountAmount: 0, total: 1500 },
        transactions: { used: 0, included: 3000, extra: 0 },
        overageAmount: 0,
        packs: 0,
      },
      customers: [],
      totals: { monthly: 1500, annual: 0 },
    };
    show(
      { ...SUBSCRIPTION, plan: 'partner' },
      {
        '/api/partner/statement': { status: 200, body: { statement } },
      },
    );

    expect(await screen.findByRole('heading', { name: 'Estado de cuenta' })).toBeDefined();
    expect(await screen.findByText(/Aún no hay clientes/)).toBeDefined();
  });

  it('shows no statement to an Organization that is not a partner', async () => {
    const fetchMock = show();

    await screen.findByText('Plan Pro · pago mensual');
    expect(screen.queryByRole('heading', { name: 'Estado de cuenta' })).toBeNull();
    expect(requestsMade(fetchMock)).not.toContain('GET /api/partner/statement');
  });

  it('offers no choice on the partner plan, which BillingSoft assigns', async () => {
    show({
      ...SUBSCRIPTION,
      plan: 'partner',
      charge: { price: 1500, discountAmount: 0, total: 1500 },
      users: { used: 2, limit: 5 },
      transactions: { ...SUBSCRIPTION.transactions, included: 3000, overageUnitPrice: 1.5 },
    });

    expect(await screen.findByText('Plan Socio · pago mensual')).toBeDefined();
    expect(screen.getByText(/Su plan es el de socio/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /Elegir/ })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('offers no choice on a custom plan, which is negotiated', async () => {
    show({
      ...SUBSCRIPTION,
      plan: 'custom',
      users: { used: 7, limit: null },
      transactions: {
        used: 5000,
        included: null,
        extra: 0,
        overageUnitPrice: null,
        overageAmount: null,
        packs: 0,
      },
    });

    expect(await screen.findByText(/Su plan es personalizado/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /Elegir/ })).toBeNull();
  });
});

describe('RequireApiAccess', () => {
  const page = (apiAccess: boolean) => {
    const me = meBody({ apiAccess });
    return renderWithProviders(
      <TenantSessionProvider value={{ me, organization: me.activeOrganization! }}>
        <RequireApiAccess>
          <p>Claves de API</p>
        </RequireApiAccess>
      </TenantSessionProvider>,
    );
  };

  it('shows the API page when the plan includes it', () => {
    page(true);

    expect(screen.getByText('Claves de API')).toBeDefined();
  });

  it('explains instead when it does not', () => {
    page(false);

    expect(screen.getByText('La API no está incluida en su plan')).toBeDefined();
    expect(screen.queryByText('Claves de API')).toBeNull();
  });
});
