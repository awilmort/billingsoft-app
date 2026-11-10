/** @vitest-environment jsdom */
import type { Subscription } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequireApiAccess } from '@/components/tenant/can';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { meBody } from '@/test/fixtures';
import { renderAsTenantPage, renderWithProviders } from '@/test/render';
import { TenantSessionProvider } from '../tenant-session';
import { SubscriptionView } from './subscription-view';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SUBSCRIPTION: Subscription = {
  plan: 'pro',
  billingInterval: 'monthly',
  status: 'active',
  billedBy: 'billingsoft',
  charge: { price: 800, discountAmount: 0, total: 800 },
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  users: { used: 2, limit: 3 },
  transactions: { used: 100, included: 1000, extra: 0, overageUnitPrice: 2.4, overageAmount: 0 },
};

const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

const show = (subscription = SUBSCRIPTION, extra: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    '/api/subscription': { status: 200, body: { subscription } },
    ...extra,
  });
  renderAsTenantPage(<SubscriptionView />);
  return fetchMock;
};

describe('SubscriptionView', () => {
  it('shows the plan and its usage, the plans to choose from, and where payments will be', async () => {
    show();

    expect(await screen.findByText('Plan Pro · pago mensual')).toBeDefined();
    expect(screen.getByText('100 de 1000')).toBeDefined();
    expect(within(card('Esencial')).getByText('RD$475')).toBeDefined();
    expect(within(card('Pro')).getByText('Plan actual')).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,500')).toBeDefined();
    expect(within(card('Max')).getByText('Transacción adicional: RD$1.50')).toBeDefined();
    expect(screen.getByText(/pagos que haya hecho/)).toBeDefined();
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

    expect(await screen.findByText(/Su plan lo gestiona su proveedor/)).toBeDefined();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: /Elegir/ })).toBeNull();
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
