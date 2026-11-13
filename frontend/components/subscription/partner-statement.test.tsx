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
  billingInterval: 'monthly' as const,
  charge: { price: 800, discountAmount: 240, total: 560 },
  transactions: { used: 10, included: 1000, extra: 0 },
  overageAmount: 0,
  ...overrides,
});

const STATEMENT: PartnerStatement = {
  currency: 'DOP',
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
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
      ...line({
        billingInterval: 'annual',
        charge: { price: 8640, discountAmount: 2592, total: 6048 },
      }),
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
  totals: { monthly: 2402, annual: 6048 },
};

const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(name) }));

describe('PartnerStatementView', () => {
  it('shows what is billed each month, with the month it is for', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText('RD$2,402')).toBeDefined();
    expect(screen.getByText(/Lo que BillingSoft factura por noviembre de 2026/)).toBeDefined();
  });

  it('keeps plans paid a year up front apart from the monthly total', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText(/Más RD\$6,048 por los planes pagados un año/)).toBeDefined();
    expect(row('Colmado').getByText(/RD\$6,048/).textContent).toContain('/año');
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
        statement={{ ...STATEMENT, customers: [], totals: { monthly: 1500, annual: 0 } }}
      />,
    );

    // The total, and the fee row it is made of.
    expect(screen.getAllByText('RD$1,500')).toHaveLength(2);
    expect(screen.getByText(/Aún no hay clientes/)).toBeDefined();
    expect(screen.queryByText(/Más RD\$/)).toBeNull();
  });

  it('explains the rules it is worked out by', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    expect(screen.getByText(/30% menos que el precio al público/)).toBeDefined();
    expect(screen.getByText(/Aún no se factura nada/)).toBeDefined();
  });

  it('is a table a keyboard user can scroll, named for what it holds', () => {
    renderWithProviders(<PartnerStatementView statement={STATEMENT} />);

    const region = screen.getByRole('region', { name: /Estado de cuenta de noviembre de 2026/ });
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

    expect(await screen.findByText('RD$2,402')).toBeDefined();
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
