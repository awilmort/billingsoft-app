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
  prepaid: false,
  term: null,
  termsAccepted: true,
  priceChange: null,
  charge: { price: 8640, discountAmount: 0, total: 8640 },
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
    expect(screen.getByText(/Las transacciones de su plan se reinician el 1 dic/)).toBeDefined();
    expect(screen.queryByText(/transacciones? adicional/)).toBeNull();
  });

  it('tells the day the plan is charged apart from the day its transactions start again', () => {
    show({ nextChargeOn: '2026-12-28' });

    const note = screen.getByText(/se reinician el 1 dic/);
    expect(note.textContent).toContain('Su plan se cobra el 28 dic');
  });

  it('tells a trial that its documents are not taken from the plan', () => {
    show({ status: 'trial', trialEndsAt: '2026-12-01T04:00:00.000Z' });

    expect(screen.getByText(/no se descuentan de su plan/)).toBeDefined();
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
        packs: 0,
      },
    });

    const notice = screen.getByText(/Sigue emitiendo sin interrupción/);
    expect(notice.textContent).toContain(
      '250 transacciones adicionales: RD$600 (RD$2.40 cada una)',
    );
  });

  it('says how many transactions are left and what one more costs', () => {
    show();

    expect(
      screen.getByText(
        'Le quedan 900 transacciones incluidas este mes. Cada transacción adicional cuesta RD$2.40.',
      ),
    ).toBeDefined();
  });

  it('says none are left once they are used', () => {
    show({ transactions: { ...SUBSCRIPTION.transactions, used: 1000 } });

    expect(screen.getByText(/No le quedan transacciones incluidas/)).toBeDefined();
  });

  it('recommends the plan that would have cost less, with what each cost', () => {
    show({
      plan: 'max',
      transactions: {
        used: 6000,
        included: 3000,
        extra: 3000,
        overageUnitPrice: 1.5,
        overageAmount: 4500,
        packs: 0,
      },
      recommendation: {
        plan: 'business',
        transactions: 10_000,
        monthlyPrice: 4500,
        currentMonthTotal: 6000,
      },
    });

    expect(
      screen.getByText(
        /su plan le ha costado RD\$6,000\. Con el plan Business \(10[.,]000 transacciones al mes\) habría pagado RD\$4,500/,
      ),
    ).toBeDefined();
  });

  it('recommends a custom plan beyond the largest', () => {
    show({
      recommendation: {
        plan: 'custom',
        transactions: 40_000,
        monthlyPrice: 16_000,
        currentMonthTotal: 17_500,
      },
    });

    expect(
      screen.getByText(
        /plan personalizado de 40[.,]000 transacciones al mes habría pagado RD\$16,000/,
      ),
    ).toBeDefined();
  });

  it('shows no recommendation, nor prices, to an Organization its partner charges', () => {
    show(
      {
        recommendation: {
          plan: 'business',
          transactions: 10_000,
          monthlyPrice: 4500,
          currentMonthTotal: 6000,
        },
      },
      false,
    );

    expect(screen.queryByText(/habría pagado/)).toBeNull();
    expect(screen.queryByText(/transacción adicional cuesta/)).toBeNull();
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
          packs: 0,
        },
      },
      false,
    );

    const notice = screen.getByText(/Sigue emitiendo sin interrupción/);
    expect(notice.textContent).toContain('1 transacción adicional.');
    expect(notice.textContent).not.toContain('RD$');
    expect(screen.getByText(/BillingSoft no le factura/)).toBeDefined();
  });

  it('shows the end of a trial, and says what happens when nothing is paid after it', () => {
    const { unmount } = show({ status: 'trial', trialEndsAt: '2026-11-24T04:00:00.000Z' });
    expect(screen.getByText(/Prueba gratis hasta el/)).toBeDefined();
    unmount();

    show({ status: 'locked', prepaid: true, lockedReason: 'trial_ended' });
    expect(
      screen.getByText(/BillingSoft no emitirá comprobantes hasta que se suscriba/),
    ).toBeDefined();
  });

  describe('of an Organization that pays by card, in advance', () => {
    const prepaid = (used: number, packs = 0) =>
      show({
        prepaid: true,
        transactions: { ...SUBSCRIPTION.transactions, used, packs },
      });

    it.each([
      [800, /Ha usado el 80 % de sus transacciones/],
      [900, /Ha usado el 90 % de sus transacciones/],
      [1000, /Se agotaron sus transacciones/],
    ])('warns at %i of 1000 used', (used, warning) => {
      prepaid(used);

      expect(screen.getByText(warning)).toBeDefined();
    });

    it('says nothing below 80%, and counts what it bought as available', () => {
      prepaid(700);
      expect(screen.queryByText(/Ha usado el/)).toBeNull();
    });

    it('does not warn while what it bought is still plenty, and says how much is left', () => {
      prepaid(1000, 1000);

      expect(screen.queryByText(/Se agotaron sus transacciones/)).toBeNull();
      expect(screen.getByText(/Tiene 1000 transacciones adicionales disponibles/)).toBeDefined();
    });

    it('says a renewal could not be charged while it can still issue', () => {
      show({
        prepaid: true,
        status: 'grace',
        term: {
          start: '2026-11-13T04:00:00.000Z',
          end: '2026-12-13T04:00:00.000Z',
          periodMonths: 1,
        },
      });

      expect(screen.getByText(/No pudimos cobrar su renovación/)).toBeDefined();
    });

    it('says a discount stopped covering the plan, when it has days to pay and no term', () => {
      show({ prepaid: true, status: 'grace', term: null });

      expect(screen.getByText(/ya no está cubierto por un descuento/)).toBeDefined();
      expect(screen.queryByText(/No pudimos cobrar su renovación/)).toBeNull();
    });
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
        packs: 0,
      },
    });

    expect(screen.getByText('7 (sin límite)')).toBeDefined();
    expect(screen.getByText('5000 (sin límite)')).toBeDefined();
    expect(screen.queryByText(/de las transacciones incluidas/)).toBeNull();
  });
});
