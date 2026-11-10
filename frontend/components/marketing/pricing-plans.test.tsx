/** @vitest-environment jsdom */
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { PricingPlans, trialHref } from './pricing-plans';

const card = (name: string) => screen.getByRole('heading', { name }).closest('li')!;

describe('PricingPlans', () => {
  it('shows the three plans with their monthly prices, users and transactions', () => {
    renderWithProviders(<PricingPlans locale="es" />);

    const essential = within(card('Esencial'));
    expect(essential.getByText('RD$475')).toBeDefined();
    expect(essential.getByText('1 usuario')).toBeDefined();
    expect(essential.getByText('300 transacciones al mes')).toBeDefined();
    expect(essential.getByText('Se factura cada mes')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$800')).toBeDefined();
    expect(within(card('Pro')).getByText('3 usuarios')).toBeDefined();
    expect(within(card('Pro')).getByText('1000 transacciones al mes')).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,500')).toBeDefined();
    expect(within(card('Max')).getByText('5 usuarios')).toBeDefined();
    expect(within(card('Max')).getByText('3000 transacciones al mes')).toBeDefined();
  });

  it('gives every plan the same features', () => {
    renderWithProviders(<PricingPlans locale="es" />);

    for (const name of ['Esencial', 'Pro', 'Max']) {
      const plan = within(card(name));
      expect(plan.getByText('Emisión de todos los tipos de e-CF')).toBeDefined();
      expect(plan.getByText('PDF con QR y XML de cada comprobante')).toBeDefined();
      expect(plan.getByText('Recepción y aprobación comercial')).toBeDefined();
      expect(plan.getByText('Conservación de sus comprobantes')).toBeDefined();
    }
  });

  it('switches to annual: twelve months less 10%, shown per month and as a year', () => {
    renderWithProviders(<PricingPlans locale="es" />);

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));

    const essential = within(card('Esencial'));
    expect(essential.getByText('RD$427.50')).toBeDefined();
    expect(essential.getByText(/RD\$5,130 al año, en un solo pago/)).toBeDefined();
    expect(essential.getByText('Ahorra RD$570 al año')).toBeDefined();
    expect(within(card('Pro')).getByText('RD$720')).toBeDefined();
    expect(within(card('Pro')).getByText(/RD\$8,640 al año/)).toBeDefined();
    expect(within(card('Max')).getByText('RD$1,350')).toBeDefined();
    expect(within(card('Max')).getByText('Ahorra RD$1,800 al año')).toBeDefined();

    fireEvent.click(screen.getByRole('radio', { name: /Mensual/ }));
    expect(within(card('Esencial')).getByText('RD$475')).toBeDefined();
  });

  it('announces the annual saving on the toggle, and starts monthly', () => {
    renderWithProviders(<PricingPlans locale="es" />);

    expect(screen.getByRole('radio', { name: /Anual/ }).textContent).toContain('Ahorre 10%');
    expect(screen.getByRole('radio', { name: /Mensual/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('starts the trial with the plan and the interval chosen', () => {
    renderWithProviders(<PricingPlans locale="es" />);

    const link = () => within(card('Pro')).getByRole('link', { name: 'Probar 15 días gratis' });
    expect(link().getAttribute('href')).toBe('/prueba-gratis?plan=pro&interval=monthly');

    fireEvent.click(screen.getByRole('radio', { name: /Anual/ }));
    expect(link().getAttribute('href')).toBe('/prueba-gratis?plan=pro&interval=annual');
  });

  it('sends a custom need to a proposal request', () => {
    renderWithProviders(<PricingPlans locale="en" />, { locale: 'en' });

    expect(screen.getByRole('link', { name: 'Request a proposal' }).getAttribute('href')).toBe(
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
});
