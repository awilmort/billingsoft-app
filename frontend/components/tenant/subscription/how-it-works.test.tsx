/** @vitest-environment jsdom */
import type { Subscription } from '@billingsoft/shared';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { HowItWorks } from './how-it-works';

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
  period: { start: '2026-12-01T04:00:00.000Z', end: '2027-01-01T04:00:00.000Z' },
  nextChargeOn: '2026-12-28',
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

const show = (change: Partial<Subscription> = {}) =>
  renderWithProviders(<HowItWorks subscription={{ ...SUBSCRIPTION, ...change }} />);

describe('HowItWorks', () => {
  it('is help, closed until asked for', () => {
    show();

    const details = screen.getByText('¿Cómo funcionan mi cobro y mis transacciones?')
      .parentElement as HTMLDetailsElement;
    expect(details.open).toBe(false);
  });

  it('says the day the plan is charged and that transactions start again on the 1st', () => {
    show();

    expect(screen.getByText(/se cobra por adelantado el día 28 de cada mes/)).toBeDefined();
    expect(screen.getByText(/se reinician el día 1 de cada mes/)).toBeDefined();
    expect(screen.getByText('día 28')).toBeDefined();
    expect(screen.getByText('día 1')).toBeDefined();
  });

  it('says what happens past the plan’s transactions: extras charged later, or packs to buy', () => {
    show();
    expect(
      screen.getByText(/se cobran en el primer cobro después de que el mes termina/),
    ).toBeDefined();

    show({ prepaid: true });
    expect(screen.getByText(/compre más: las que compra no vencen/)).toBeDefined();
  });

  it('warns that a charge on the 29th to the 31st falls on the last day of shorter months', () => {
    show({ nextChargeOn: '2026-12-31' });

    expect(
      screen.getByText(/En los meses más cortos se cobra el último día del mes/),
    ).toBeDefined();
  });

  it('has no charge to show when nothing is charged to the Organization', () => {
    show({ nextChargeOn: null });

    expect(screen.queryByText('Cobro de su plan')).toBeNull();
    expect(screen.getByText('Transacciones de su plan')).toBeDefined();
  });
});
