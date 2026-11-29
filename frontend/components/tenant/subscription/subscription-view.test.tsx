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
  recommendation: null,
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  nextChargeOn: null,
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
    '/api/subscription/charges': {
      status: 200,
      body: { enabled: false, transferAvailable: true, charges: [] },
    },
    // Transfers are on unless a test turns them off: that is how an Organization pays here.
    '/api/subscription/transfer': {
      status: 200,
      body: {
        available: true,
        instructions: 'Banco Popular, cuenta 123456',
        receiptPhone: '809-555-0100',
      },
    },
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
        body: planCatalog({
          essential: 500,
          pro: 1000,
          max: 2000,
          business: 5000,
          scale: 12_500,
          partner: 2500,
        }),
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

  const transferQuote = (plan: string, billingInterval: string, total: number) => ({
    [`/api/subscription/transfer/quote?plan=${plan}&billingInterval=${billingInterval}`]: {
      status: 200,
      body: {
        plan,
        billingInterval,
        quote: {
          lines: [
            { kind: 'plan', description: `Suscripción BillingSoft — plan ${plan}`, amount: total },
          ],
          subtotal: total,
          itbis: 0,
          total,
        },
      },
    },
  });

  it('subscribes to the plan chosen by transfer, charged in full from today, and says where to send it', async () => {
    const fetchMock = show(SUBSCRIPTION, {
      ...transferQuote('max', 'monthly', 1500),
      'POST /api/subscription/transfer': {
        status: 201,
        body: { transfer: { status: 'pending', requestedAt: '2026-11-13T15:00:00.000Z' } },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar a Max' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Banco Popular, cuenta 123456')).toBeDefined();
    expect(within(dialog).getByText(/al 809-555-0100/)).toBeDefined();
    expect(within(dialog).getByText(/Cambiar de plan se cobra completo hoy/)).toBeDefined();
    const sent = within(dialog).getByRole('button', { name: 'Ya transferí RD$1,500' });
    expect((sent as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(sent);

    expect(await within(dialog).findByText(/Confirmaremos su transferencia/)).toBeDefined();
    const index = requestsMade(fetchMock).indexOf('POST /api/subscription/transfer');
    expect(sentBody(fetchMock, index)).toEqual({
      plan: 'max',
      billingInterval: 'monthly',
      acceptTerms: true,
    });
  });

  it('switches to annual payment: prices per month and per year, and the change for the current plan', async () => {
    const fetchMock = show(SUBSCRIPTION, {
      ...transferQuote('pro', 'annual', 8640),
      'POST /api/subscription/transfer': {
        status: 201,
        body: { transfer: { status: 'pending', requestedAt: '2026-11-13T15:00:00.000Z' } },
      },
    });
    await screen.findByText('Plan Pro · pago mensual');

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));

    expect(within(card('Esencial')).getByText('RD$427.50')).toBeDefined();
    expect(within(card('Pro')).getByText(/RD\$8,640 al año/)).toBeDefined();
    fireEvent.click(within(card('Pro')).getByRole('button', { name: 'Cambiar al pago anual' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Banco Popular, cuenta 123456');
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya transferí RD$8,640' }));

    await within(dialog).findByText(/Confirmaremos su transferencia/);
    const index = requestsMade(fetchMock).indexOf('POST /api/subscription/transfer');
    expect(sentBody(fetchMock, index)).toEqual({
      plan: 'pro',
      billingInterval: 'annual',
      acceptTerms: true,
    });
  });

  it.each([
    ['overdue', 'No hemos podido confirmar el pago de un cobro por transferencia'],
    ['operator', 'BillingSoft bloqueó su cuenta'],
  ] as const)(
    'says plainly when the account is locked (%s), though it pays by transfer',
    async (lockedReason, text) => {
      show({ ...SUBSCRIPTION, status: 'locked', lockedReason });

      const alert = await screen.findByRole('alert');

      expect(alert.textContent).toContain('Su cuenta está bloqueada');
      expect(alert.textContent).toContain(text);
    },
  );

  it('shows nothing about a lock for an Organization that is not locked and does not pay by card', async () => {
    show();

    await screen.findByText('Plan Pro · pago mensual');
    expect(screen.queryByText('Su cuenta está bloqueada')).toBeNull();
  });

  it('cannot re-choose the plan it is on, at the period it pays', async () => {
    show();

    const current = await screen.findByRole('button', { name: 'Es su plan' });
    expect((current as HTMLButtonElement).disabled).toBe(true);
  });

  it('says why a change was refused, and keeps the plan', async () => {
    show(SUBSCRIPTION, {
      ...transferQuote('essential', 'monthly', 475),
      'POST /api/subscription/transfer': {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message:
              'Tiene 3 usuarios activos y el plan elegido incluye 1. Desactive usuarios antes de cambiar.',
          },
        },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar a Esencial' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Banco Popular, cuenta 123456');
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ya transferí RD$475' }));

    expect((await within(dialog).findByRole('alert')).textContent).toContain('Desactive usuarios');
    // Nothing was reported as done.
    expect(within(dialog).queryByText(/Confirmaremos su transferencia/)).toBeNull();
  });

  it('offers only what is on: a card when there is no account to send a transfer to, and nothing when neither is', async () => {
    show(SUBSCRIPTION, {
      '/api/subscription/transfer': {
        status: 200,
        body: { available: false, instructions: '', receiptPhone: '' },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar a Max' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/no hay una forma de pago disponible/)).toBeDefined();
    expect(within(dialog).queryByRole('radio')).toBeNull();
  });

  it('offers no choice to an Organization whose plan its partner manages', async () => {
    show({ ...SUBSCRIPTION, billedBy: 'partner' });

    expect((await screen.findAllByText(/Su plan lo gestiona su proveedor/)).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole('button', { name: 'Cancelar suscripción' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: /Cambiar a|Elegir/ })).toBeNull();
  });

  it('shows a partner what it owes, besides its plan', async () => {
    const statement = {
      currency: 'DOP',
      period: SUBSCRIPTION.period,
      nextChargeOn: null,
      platform: {
        plan: 'partner',
        charge: { price: 1500, discountAmount: 0, total: 1500 },
        transactions: { used: 0, included: 3000, extra: 0 },
        overageAmount: 0,
      },
      customers: [],
      totals: { monthly: 1500 },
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
    expect(screen.queryByRole('button', { name: /Cambiar a|Elegir/ })).toBeNull();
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
    expect(screen.queryByRole('button', { name: /Cambiar a|Elegir/ })).toBeNull();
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
