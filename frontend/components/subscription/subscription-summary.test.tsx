/** @vitest-environment jsdom */
import type { Subscription } from '@billingsoft/shared';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { SubscriptionSummary } from './subscription-summary';

const SUBSCRIPTION: Subscription = {
  plan: 'pro',
  billingInterval: 'annual',
  status: 'active',
  billedBy: 'billingsoft',
  charge: { price: 8640, discountAmount: 0, total: 8640 },
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  users: { used: 2, limit: 3 },
  transactions: { used: 100, included: 1000, extra: 0, overageUnitPrice: 2.4, overageAmount: 0 },
};

const show = (change: Partial<Subscription> = {}, showAmounts = true) =>
  renderWithProviders(
    <SubscriptionSummary subscription={{ ...SUBSCRIPTION, ...change }} showAmounts={showAmounts} />,
  );

describe('SubscriptionSummary', () => {
  it('names the plan and its billing, and what has been used of users and transactions', () => {
    show();

    expect(screen.getByText('Plan Pro · pago anual')).toBeDefined();
    expect(screen.getByText('2 de 3')).toBeDefined();
    expect(screen.getByText('100 de 1000')).toBeDefined();
    expect(screen.getByText(/Se reinicia el/)).toBeDefined();
    expect(screen.queryByText(/transacciones? adicional/)).toBeNull();
  });

  it('warns close to the limit, without alarm', () => {
    show({
      transactions: { ...SUBSCRIPTION.transactions, used: 850 },
    });

    expect(screen.getByText(/Ha usado el 85 % de las transacciones incluidas/)).toBeDefined();
  });

  it('says issuing continues past the limit, and what the extra transactions cost', () => {
    show({
      transactions: {
        used: 1250,
        included: 1000,
        extra: 250,
        overageUnitPrice: 2.4,
        overageAmount: 600,
      },
    });

    const notice = screen.getByText(/Sigue emitiendo sin interrupción/);
    expect(notice.textContent).toContain(
      '250 transacciones adicionales: RD$600 (RD$2.40 cada una)',
    );
  });

  it('says nothing of a discount an Organization does not have', () => {
    show();

    expect(screen.queryByText(/descuento/)).toBeNull();
  });

  it('shows a percentage discount with the price it comes to', () => {
    show({
      discount: { kind: 'percent', value: 10 },
      charge: { price: 8640, discountAmount: 864, total: 7776 },
    });

    expect(
      screen.getByText(
        'Con su descuento de 10 % (−RD$864 sobre RD$8,640), el plan se cobra a RD$7,776 por año.',
      ),
    ).toBeDefined();
  });

  it('shows a discount in pesos with the price it comes to, a month’s on a monthly plan', () => {
    show({
      billingInterval: 'monthly',
      discount: { kind: 'amount', value: 100 },
      charge: { price: 800, discountAmount: 100, total: 700 },
    });

    expect(
      screen.getByText(
        'Con su descuento de RD$100 (−RD$100 sobre RD$800), el plan se cobra a RD$700 por mes.',
      ),
    ).toBeDefined();
  });

  it('keeps the discount from an Organization whose plan its partner charges', () => {
    show(
      {
        billedBy: 'partner',
        discount: { kind: 'percent', value: 10 },
        charge: { price: 8640, discountAmount: 864, total: 7776 },
      },
      false,
    );

    expect(screen.queryByText(/descuento/)).toBeNull();
  });

  it('leaves out the amounts for an Organization whose plan its partner charges', () => {
    show(
      {
        billedBy: 'partner',
        transactions: {
          used: 1001,
          included: 1000,
          extra: 1,
          overageUnitPrice: 2.4,
          overageAmount: 2.4,
        },
      },
      false,
    );

    const notice = screen.getByText(/Sigue emitiendo sin interrupción/);
    expect(notice.textContent).toContain('1 transacción adicional.');
    expect(notice.textContent).not.toContain('RD$');
    expect(screen.getByText(/BillingSoft no le factura/)).toBeDefined();
  });

  it('shows the end of a trial, and says when it has passed', () => {
    const { unmount } = show({ status: 'trial', trialEndsAt: '2026-11-24T04:00:00.000Z' });
    expect(screen.getByText(/Prueba gratis hasta el/)).toBeDefined();
    unmount();

    show({ status: 'trial_expired', trialEndsAt: '2026-11-01T04:00:00.000Z' });
    expect(screen.getByText(/Su prueba gratis terminó el/)).toBeDefined();
    expect(screen.getByText(/Escríbanos para suscribirse/)).toBeDefined();
  });

  it('says when every user the plan includes is taken', () => {
    show({ users: { used: 3, limit: 3 } });

    expect(screen.getByText('Su plan no tiene más usuarios disponibles.')).toBeDefined();
  });

  it('has no limits to show on a custom plan', () => {
    show({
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

    expect(screen.getByText('7 (sin límite)')).toBeDefined();
    expect(screen.getByText('5000 (sin límite)')).toBeDefined();
    expect(screen.queryByText(/de las transacciones incluidas/)).toBeNull();
  });
});
