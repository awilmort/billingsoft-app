/** @vitest-environment jsdom */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { planCatalog } from '@billingsoft/shared';
import { renderWithProviders } from '@/test/render';
import { PartnerPlan } from './partner-plan';

describe('PartnerPlan', () => {
  it('states the platform fee, monthly and paid a year up front, and what it includes', () => {
    renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);

    expect(screen.getByRole('heading', { name: /Plan Socio/ })).toBeDefined();
    // Besides the fee, RD$1,500 is also Max's retail price, further down the page.
    const fee = within(
      screen.getByRole('heading', { name: 'Tarifa de plataforma' }).parentElement!,
    );
    expect(fee.getByText('RD$1,500')).toBeDefined();
    expect(screen.getByText(/O RD\$16,200 al año, pagando por adelantado/)).toBeDefined();
    expect(screen.getByText('API REST, webhooks y ambiente de pruebas')).toBeDefined();
    expect(
      screen.getByText('Su propia organización: 5 usuarios y 3000 transacciones al mes'),
    ).toBeDefined();
  });

  it('says its customers certify without leaving the partner’s software', () => {
    renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);

    expect(
      screen.getByText(
        /se certifican ante la DGII sin salir de su software: componente incrustable o API/,
      ),
    ).toBeDefined();
  });

  it('shows what each plan costs a partner next to its retail price: 30% below', () => {
    renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);

    expect(
      screen.getByRole('heading', { name: /30% menos que el precio al público/ }),
    ).toBeDefined();
    const row = (plan: string) => within(screen.getByRole('row', { name: new RegExp(`^${plan}`) }));
    expect(row('Esencial').getByText('RD$475')).toBeDefined();
    expect(row('Esencial').getByText('RD$332.50')).toBeDefined();
    expect(row('Pro').getByText('RD$800')).toBeDefined();
    expect(row('Pro').getByText('RD$560')).toBeDefined();
    expect(row('Max').getByText('RD$1,500')).toBeDefined();
    expect(row('Max').getByText('RD$1,050')).toBeDefined();
  });

  it('says the partner sets its own price, and that only production documents count', () => {
    renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);

    expect(screen.getByText(/Usted fija el precio que sus clientes le pagan/)).toBeDefined();
    expect(screen.getByText(/Solo cuentan los comprobantes emitidos en producción/)).toBeDefined();
  });

  it('invites to become a partner through the contact page, in the reader’s language', () => {
    const { unmount } = renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);
    expect(screen.getByRole('link', { name: 'Hacerme socio' }).getAttribute('href')).toBe(
      '/contacto',
    );
    unmount();

    renderWithProviders(<PartnerPlan locale="en" catalog={planCatalog()} />, { locale: 'en' });
    expect(screen.getByRole('link', { name: 'Become a partner' }).getAttribute('href')).toBe(
      '/en/contacto',
    );
  });

  it('can be reached by its anchor from the pricing page', () => {
    const { container } = renderWithProviders(<PartnerPlan locale="es" catalog={planCatalog()} />);

    expect(container.querySelector('section#socios')).not.toBeNull();
  });

  it('shows the prices of the catalog it is given: an operator’s edit, not the ones it started from', () => {
    const edited = planCatalog({
      essential: 500,
      pro: 1000,
      max: 2000,
      business: 5000,
      scale: 12_500,
      partner: 2500,
    });
    renderWithProviders(<PartnerPlan locale="es" catalog={edited} />);

    const fee = within(
      screen.getByRole('heading', { name: 'Tarifa de plataforma' }).parentElement!,
    );
    expect(fee.getByText('RD$2,500')).toBeDefined();
    expect(screen.getByText(/O RD\$27,000 al año/)).toBeDefined();
    const row = (plan: string) => within(screen.getByRole('row', { name: new RegExp(`^${plan}`) }));
    expect(row('Pro').getByText('RD$1,000')).toBeDefined();
    expect(row('Pro').getByText('RD$700')).toBeDefined();
  });
});
