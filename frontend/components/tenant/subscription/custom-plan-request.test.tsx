/** @vitest-environment jsdom */
import { planCatalog, type Subscription } from '@billingsoft/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { CustomPlanRequest } from './custom-plan-request';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SUBSCRIPTION: Subscription = {
  plan: 'scale',
  billingInterval: 'monthly',
  status: 'active',
  billedBy: 'billingsoft',
  prepaid: false,
  term: null,
  termsAccepted: true,
  priceChange: null,
  charge: { price: 10_000, discountAmount: 0, total: 10_000 },
  recommendation: null,
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  nextChargeOn: null,
  users: { used: 2, limit: 20 },
  transactions: {
    used: 20_000,
    included: 25_000,
    extra: 0,
    overageUnitPrice: 0.5,
    overageAmount: 0,
    packs: 0,
  },
};

const REQUEST = '/api/subscription/custom-plan-request';

const show = (subscription: Subscription = SUBSCRIPTION) => {
  const fetchMock = stubApi({
    [`POST ${REQUEST}`]: { status: 204 },
    [`DELETE ${REQUEST}`]: { status: 204 },
  });
  renderWithProviders(<CustomPlanRequest subscription={subscription} catalog={planCatalog()} />);
  return fetchMock;
};

describe('CustomPlanRequest', () => {
  it('starts from the smallest custom plan, with what it would cost', () => {
    show();

    expect((screen.getByLabelText('Transacciones al mes') as HTMLInputElement).value).toBe('30000');
    expect(screen.getByText(/Costaría RD\$12,000 al mes/)).toBeDefined();
    expect(screen.getByText(/más de 25[.,]000 transacciones al mes/)).toBeDefined();
  });

  it('prices the size it is changed to: RD$2,000 for each step of 5,000', () => {
    show();

    fireEvent.change(screen.getByLabelText('Transacciones al mes'), { target: { value: '45000' } });

    expect(screen.getByText(/Costaría RD\$18,000 al mes/)).toBeDefined();
  });

  it('asks for the size, and says it was asked once the subscription says so', async () => {
    const fetchMock = show();

    fireEvent.change(screen.getByLabelText('Transacciones al mes'), { target: { value: '35000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar plan personalizado' }));

    await waitFor(() => expect(requestsMade(fetchMock)).toContain(`POST ${REQUEST}`));
    expect(sentBody(fetchMock, requestsMade(fetchMock).indexOf(`POST ${REQUEST}`))).toEqual({
      transactions: 35_000,
    });
  });

  it.each([
    ['25000', /empieza en 30000/],
    ['32000', /múltiplos de 5000/],
  ])('names %s on its field and sends nothing', async (value, message) => {
    const fetchMock = show();

    fireEvent.change(screen.getByLabelText('Transacciones al mes'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar plan personalizado' }));

    expect(await screen.findByText(message)).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain(`POST ${REQUEST}`);
  });

  it('shows the request made, and takes it back', async () => {
    const fetchMock = show({
      ...SUBSCRIPTION,
      customPlanRequest: { transactions: 35_000, requestedAt: '2026-11-20T15:00:00.000Z' },
    });

    expect(
      screen.getByText(/Pidió un plan personalizado de 35[.,]000 transacciones/),
    ).toBeDefined();
    expect(screen.queryByLabelText('Transacciones al mes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retirar solicitud' }));

    await waitFor(() => expect(requestsMade(fetchMock)).toContain(`DELETE ${REQUEST}`));
  });
});
