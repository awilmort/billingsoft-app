/** @vitest-environment jsdom */
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { planCatalog } from '@billingsoft/shared';
import { renderWithProviders } from '@/test/render';
import { PricingPlans, trialHref } from './pricing-plans';

const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

describe('PricingPlans', () => {
  it('shows the three plans with their monthly prices, users and transactions', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    const essential = within(card('Esencial'));
    expect(essential.getByText('RD$530')).toBeDefined();
    expect(essential.getByText('1 usuario')).toBeDefined();
    expect(essential.getByText('300 transacciones al mes')).toBeDefined();
    expect(essential.getByText('Se paga por adelantado cada mes')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$870')).toBeDefined();
    expect(within(card('Pro')).getByText('3 usuarios')).toBeDefined();
    expect(within(card('Pro')).getByText('1000 transacciones al mes')).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,610')).toBeDefined();
    expect(within(card('Max')).getByText('5 usuarios')).toBeDefined();
    expect(within(card('Max')).getByText('3000 transacciones al mes')).toBeDefined();
  });

  it('gives every plan the same features', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    for (const name of ['Esencial', 'Pro', 'Max']) {
      const plan = within(card(name));
      expect(plan.getByText('Emisión de todos los tipos de e-CF')).toBeDefined();
      expect(plan.getByText('PDF con QR y XML de cada comprobante')).toBeDefined();
      expect(plan.getByText('Recepción y aprobación comercial')).toBeDefined();
      expect(plan.getByText('Conservación de sus comprobantes')).toBeDefined();
    }
  });

  it('includes the API in Pro and Max, and not in Esencial', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    expect(within(card('Esencial')).queryByText('API REST y webhooks')).toBeNull();
    expect(within(card('Pro')).getByText('API REST y webhooks')).toBeDefined();
    expect(within(card('Max')).getByText('API REST y webhooks')).toBeDefined();
  });

  it('switches to annual: twelve months less 10%, shown per month and as a year', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));

    const essential = within(card('Esencial'));
    expect(essential.getByText('RD$477')).toBeDefined();
    expect(essential.getByText(/RD\$5,724 al año, por adelantado/)).toBeDefined();
    expect(essential.getByText('Ahorra RD$636 al año')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$783')).toBeDefined();
    expect(within(card('Pro')).getByText(/RD\$9,396 al año/)).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,449')).toBeDefined();
    expect(within(card('Max')).getByText('Ahorra RD$1,932 al año')).toBeDefined();

    fireEvent.click(screen.getByRole('radio', { name: /Mensual/ }));
    expect(within(card('Esencial')).getByText('RD$530')).toBeDefined();
  });

  it('announces the annual saving on the toggle, and starts monthly', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    expect(screen.getByRole('radio', { name: /Anual/ }).textContent).toContain('Ahorre 10%');
    expect(screen.getByRole('radio', { name: /Mensual/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('starts the trial with the plan and the interval chosen', () => {
    renderWithProviders(<PricingPlans locale="es" catalog={planCatalog()} />);

    const link = () => within(card('Pro')).getByRole('link', { name: 'Probar 15 días gratis' });
    expect(link().getAttribute('href')).toBe('/prueba-gratis?plan=pro&interval=monthly');

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));
    expect(link().getAttribute('href')).toBe('/prueba-gratis?plan=pro&interval=annual');
  });

  it('shows the five plans, each cheaper per transaction than the one before', () => {
    renderWithProviders(<PricingPlans locale="en" catalog={planCatalog()} />, { locale: 'en' });

    for (const [name, price] of [
      ['Essential', 'RD$530'],
      ['Pro', 'RD$870'],
      ['Max', 'RD$1,610'],
      ['Business', 'RD$4,760'],
      ['Scale', 'RD$10,550'],
    ] as const) {
      expect(within(card(name)).getByText(price)).toBeDefined();
    }
  });

  it('says how a custom plan is sized and priced, and sends the need to a request', () => {
    renderWithProviders(<PricingPlans locale="en" catalog={planCatalog()} />, { locale: 'en' });

    expect(screen.getByText(/more than 25,000 transactions a month/)).toBeDefined();
    expect(
      screen.getByText(/From 30,000, in steps of 5,000, at RD\$2,110 a month per step/),
    ).toBeDefined();
    expect(screen.getByRole('link', { name: 'Request a custom plan' }).getAttribute('href')).toBe(
      '/en/contacto',
    );
    expect(
      within(card('Essential'))
        .getByRole('link', { name: 'Try it free for 15 days' })
        .getAttribute('href'),
    ).toBe('/en/prueba-gratis?plan=essential&interval=monthly');
  });
});

describe('trialHref', () => {
  it('keeps each language on its own pages', () => {
    expect(trialHref('max', 'annual', 'es')).toBe('/prueba-gratis?plan=max&interval=annual');
    expect(trialHref('max', 'annual', 'en')).toBe('/en/prueba-gratis?plan=max&interval=annual');
  });

  it('shows the prices of the catalog it is given: an operator’s edit, monthly and annual', () => {
    const edited = planCatalog({
      essential: 500,
      pro: 1000,
      max: 2000,
      business: 5000,
      scale: 12_500,
      partner: 2500,
    });
    renderWithProviders(<PricingPlans locale="es" catalog={edited} />);

    expect(within(card('Esencial')).getByText('RD$500')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$1,000')).toBeDefined();
    expect(within(card('Max')).getByText('RD$2,000')).toBeDefined();
    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));
    expect(within(card('Pro')).getByText('RD$900')).toBeDefined();
    expect(within(card('Pro')).getByText(/RD\$10,800 al año/)).toBeDefined();
  });
});
