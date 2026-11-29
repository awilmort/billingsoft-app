/** @vitest-environment jsdom */
import type { Subscription } from '@billingsoft/shared';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { CancelSubscription } from './cancel-subscription';
import { PartnerTrialStatus } from './partner-trial-status';

afterEach(() => {
  vi.unstubAllGlobals();
});

const FUTURE = new Date(Date.now() + 20 * 86_400_000).toISOString();

const SUBSCRIPTION: Subscription = {
  plan: 'pro',
  billingInterval: 'monthly',
  status: 'active',
  prepaid: true,
  term: { start: '2026-11-13T04:00:00.000Z', end: FUTURE, periodMonths: 1 },
  termsAccepted: true,
  priceChange: null,
  billedBy: 'billingsoft',
  charge: { price: 800, discountAmount: 0, total: 800 },
  recommendation: null,
  period: { start: '2026-11-13T04:00:00.000Z', end: FUTURE },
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

const SUBSCRIPTION_PATH = '/api/subscription';

describe('CancelSubscription', () => {
  it('cancels only after the Organization confirms, saying until when, that nothing is refunded and that it can resume', async () => {
    const fetchMock = stubApi({
      [SUBSCRIPTION_PATH]: { status: 200, body: { subscription: SUBSCRIPTION } },
      [`POST ${SUBSCRIPTION_PATH}/cancel`]: { status: 204 },
    });
    renderAsTenantPage(<CancelSubscription subscription={SUBSCRIPTION} />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar suscripción' }));
    expect(screen.getByText(/Podrá seguir emitiendo comprobantes hasta el/)).toBeDefined();
    expect(screen.getByText(/no se reembolsa/)).toBeDefined();
    expect(screen.getByText(/Puede reanudar su suscripción/)).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain(`POST ${SUBSCRIPTION_PATH}/cancel`);

    fireEvent.click(screen.getByRole('button', { name: 'Sí, cancelar mi suscripción' }));
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${SUBSCRIPTION_PATH}/cancel`),
    );
  });

  it('keeps the subscription when the Organization changes its mind in the dialog', () => {
    const fetchMock = stubApi({});
    renderAsTenantPage(<CancelSubscription subscription={SUBSCRIPTION} />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar suscripción' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mantener mi suscripción' }));

    expect(requestsMade(fetchMock)).toEqual([]);
  });

  it('says it is cancelled and until when, and lets it resume while the paid term runs', async () => {
    const canceled: Subscription = {
      ...SUBSCRIPTION,
      term: { ...SUBSCRIPTION.term!, canceledAt: new Date().toISOString() },
    };
    const fetchMock = stubApi({
      [SUBSCRIPTION_PATH]: { status: 200, body: { subscription: SUBSCRIPTION } },
      [`POST ${SUBSCRIPTION_PATH}/resume`]: { status: 204 },
    });
    renderAsTenantPage(<CancelSubscription subscription={canceled} />);

    expect(screen.getByText('Su suscripción está cancelada')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Cancelar suscripción' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reanudar suscripción' }));

    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${SUBSCRIPTION_PATH}/resume`),
    );
  });

  it('has nothing to cancel on a trial, and says so', () => {
    renderAsTenantPage(
      <CancelSubscription
        subscription={{ ...SUBSCRIPTION, status: 'trial', term: null, trialEndsAt: FUTURE }}
      />,
    );

    expect(screen.getByText(/no se renueva sola/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Cancelar suscripción' })).toBeNull();
  });

  it('offers a partner’s customer nothing: its partner cancels it', () => {
    renderAsTenantPage(
      <CancelSubscription
        subscription={{ ...SUBSCRIPTION, billedBy: 'partner', prepaid: false }}
      />,
    );

    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Cancelar suscripción')).toBeNull();
  });

  it('asks to cancel a plan BillingSoft bills by hand, and can take the request back', async () => {
    const manual: Subscription = { ...SUBSCRIPTION, prepaid: false, term: null, plan: 'custom' };
    const fetchMock = stubApi({
      [SUBSCRIPTION_PATH]: { status: 200, body: { subscription: manual } },
      [`POST ${SUBSCRIPTION_PATH}/cancellation-request`]: { status: 204 },
      [`DELETE ${SUBSCRIPTION_PATH}/cancellation-request`]: { status: 204 },
    });
    const view = renderAsTenantPage(<CancelSubscription subscription={manual} />);

    fireEvent.click(screen.getByRole('button', { name: 'Solicitar cancelación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar solicitud' }));
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${SUBSCRIPTION_PATH}/cancellation-request`),
    );

    view.unmount();
    renderAsTenantPage(
      <CancelSubscription
        subscription={{ ...manual, cancellationRequestedAt: new Date().toISOString() }}
      />,
    );
    expect(screen.getByText(/Pidió cancelar su plan/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retirar solicitud' }));
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`DELETE ${SUBSCRIPTION_PATH}/cancellation-request`),
    );
  });
});

describe('PartnerTrialStatus', () => {
  const PARTNER: Subscription = {
    ...SUBSCRIPTION,
    plan: 'partner',
    prepaid: false,
    term: null,
    status: 'trial',
    trialEndsAt: FUTURE,
    partnerTrial: { role: 'partner', tenants: 2, documents: 7 },
  };

  it('tells a partner its limits and what it used, and ends the trial when it chooses to pay', async () => {
    const fetchMock = stubApi({
      [`POST ${SUBSCRIPTION_PATH}/start-paying`]: {
        status: 200,
        body: { subscription: { ...PARTNER, status: 'active', partnerTrial: undefined } },
      },
      [SUBSCRIPTION_PATH]: { status: 200, body: { subscription: PARTNER } },
    });
    renderAsTenantPage(<PartnerTrialStatus subscription={PARTNER} />);

    expect(screen.getByText(/hasta 3 clientes y 20 documentos a producción/)).toBeDefined();
    expect(screen.getByText(/cada cliente puede emitir hasta 10/)).toBeDefined();
    expect(screen.getByText(/2 clientes y 7 documentos/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar a pagar ahora' }));
    expect(requestsMade(fetchMock)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, empezar a pagar' }));

    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${SUBSCRIPTION_PATH}/start-paying`),
    );
  });

  it('is not shown to a customer, which only certifies', () => {
    renderAsTenantPage(
      <PartnerTrialStatus
        subscription={{ ...PARTNER, partnerTrial: { role: 'tenant' }, billedBy: 'partner' }}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Empezar a pagar ahora' })).toBeNull();
  });

  it('tells a partner whose trial ended that it is locked, with the way out', () => {
    renderAsTenantPage(
      <PartnerTrialStatus
        subscription={{ ...PARTNER, status: 'locked', lockedReason: 'trial_ended' }}
      />,
    );

    expect(screen.getByText('La prueba gratuita de su organización terminó')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Empezar a pagar ahora' })).toBeDefined();
  });
});
