/** @vitest-environment jsdom */
import type { PartnerStatement } from '@billingsoft/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { PartnerStatementSection, PartnerStatementView } from './partner-statement';

afterEach(() => {
  vi.unstubAllGlobals();
});

const line = (overrides: Partial<PartnerStatement['platform']> = {}) => ({
  plan: 'pro' as const,
  charge: { price: 800, discountAmount: 240, total: 560 },
  transactions: { used: 10, included: 1000, extra: 0 },
  overageAmount: 0,
  ...overrides,
});

const STATEMENT: PartnerStatement = {
  currency: 'DOP',
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  nextChargeOn: '2026-12-13',
  platform: line({
    plan: 'partner',
    charge: { price: 1500, discountAmount: 0, total: 1500 },
    transactions: { used: 40, included: 3000, extra: 0 },
  }),
  customers: [
    {
      id: 'c1',
      externalRef: 'tenant-1',
      razonSocial: 'Hotel Ejemplo SRL',
      ...line({
        plan: 'essential',
        charge: { price: 475, discountAmount: 142.5, total: 332.5 },
        transactions: { used: 302, included: 300, extra: 2 },
        overageAmount: 9.5,
      }),
    },
    {
      id: 'c2',
      externalRef: 'tenant-2',
      razonSocial: 'Colmado Doña Ana',
      prorated: 180.65,
      ...line(),
    },
    {
      id: 'c3',
      externalRef: 'tenant-3',
      razonSocial: 'Cliente a medida',
      ...line({
        plan: 'custom',
        charge: null,
        transactions: { used: 7, included: null, extra: 0 },
        overageAmount: null,
      }),
    },
  ],
  totals: { monthly: 2582.65 },
};

const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(name) }));

describe('PartnerStatementView', () => {
  it('shows what is billed each month, and says each plan is charged in advance on its cycle', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText('RD$2,582.65')).toBeDefined();
    expect(
      screen.getByText(/BillingSoft le hace un solo cobro por mes, por adelantado/),
    ).toBeDefined();
  });

  it('names the month its transactions are counted in, and the day the partner is charged next', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText(/Transacciones contadas del 1 nov\.? al 30 nov\.?/)).toBeDefined();
    expect(screen.getByText(/Su próximo cobro es el 13 dic/)).toBeDefined();
  });

  it('shows what a customer added part-way through the cycle owes for its days, on its line', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(row('Colmado').getByText(/RD\$180\.65 por los días/)).toBeDefined();
    expect(row('Hotel').queryByText(/por los días/)).toBeNull();
  });

  it('has no plan paid by the year: every charge is monthly', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.queryByText(/año/)).toBeNull();
  });

  it('lists the platform fee first, then each customer with its plan, charge and transactions', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText('Tarifa de plataforma')).toBeDefined();
    expect(within(rows[0]!).getByText('Socio')).toBeDefined();
    expect(within(rows[0]!).getByText('40 / 3000')).toBeDefined();

    const hotel = row('Hotel Ejemplo');
    expect(hotel.getByText('tenant-1')).toBeDefined();
    expect(hotel.getByText('Esencial')).toBeDefined();
    expect(hotel.getByText(/RD\$332\.50/).textContent).toContain('/mes');
    expect(hotel.getByText('302 / 300')).toBeDefined();
    // The two extra transactions, at the plan's own price.
    expect(hotel.getByText('RD$9.50')).toBeDefined();
  });

  it('shows a dash where nothing extra was used, and “a cotizar” for a custom plan', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(row('Colmado').getByText('—')).toBeDefined();
    const custom = row('Cliente a medida');
    expect(custom.getByText('A cotizar')).toBeDefined();
    expect(custom.getByText('7')).toBeDefined();
  });

  it('says there are no customers yet, with the fee alone as the total', () => {
    renderWithProviders(
      <PartnerStatementView
        statement={{ ...STATEMENT, customers: [], totals: { monthly: 1500 } }}
      />,
    );

    // The total, and the fee row it is made of.
    expect(screen.getAllByText('RD$1,500')).toHaveLength(2);
    expect(screen.getByText(/Aún no hay clientes/)).toBeDefined();
  });

  it('explains the rules it is worked out by', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText(/30% menos que el precio al público/)).toBeDefined();
    expect(screen.getByText(/de inmediato si quedan 15 o más/)).toBeDefined();
  });

  it('is a table a keyboard user can scroll, named for what it holds', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    const region = screen.getByRole('region', {
      name: /Estado de cuenta: la tarifa de plataforma/,
    });
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(within(region).getByRole('table')).toBeDefined();
  });
});

describe('PartnerStatementSection', () => {
  it('reads the statement and shows it under its title', async () => {
    stubApi({ '/api/partner/statement': { status: 200, body: { statement: STATEMENT } } });
    renderWithProviders(
      <PartnerStatementSection
        queryKey={['statement']}
        queryFn={() => fetch('/api/partner/statement').then((res) => res.json() as Promise<never>)}
      />,
    );

    expect(await screen.findByText('RD$2,582.65')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Estado de cuenta' })).toBeDefined();
  });

  it('says why when it cannot be read', async () => {
    stubApi({});
    renderWithProviders(
      <PartnerStatementSection
        queryKey={['statement-error']}
        queryFn={() => Promise.reject(new Error('Sin conexión'))}
      />,
    );

    expect(await screen.findByRole('alert')).toBeDefined();
  });
});
