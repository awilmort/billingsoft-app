/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { ContactForm } from './contact-form';

afterEach(() => {
  vi.unstubAllGlobals();
});

function fill(labels: Record<string, string>) {
  for (const [label, value] of Object.entries(labels)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

describe('ContactForm', () => {
  it('sends the request with the language it was written in, then thanks the visitor', async () => {
    const fetchMock = stubApi({ 'POST /api/contact': { status: 204 } });
    renderWithProviders(<ContactForm privacyHref="/en/privacidad" />, { locale: 'en' });

    fill({
      Name: 'Ana',
      Email: 'ana@hotel.example',
      'Company (optional)': 'Hotel SRL',
      'How can we help?': 'We would like a demo for three properties.',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/Thank you/);
    expect(sentBody(fetchMock)).toEqual({
      name: 'Ana',
      email: 'ana@hotel.example',
      // Blank optional fields are left out: the form sends what the API's schema made of it.
      company: 'Hotel SRL',
      message: 'We would like a demo for three properties.',
      locale: 'en',
    });
  });

  it('shows field errors next to their fields', async () => {
    stubApi({
      'POST /api/contact': {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: { message: 'Cuéntenos un poco más (al menos 10 caracteres).' },
          },
        },
      },
    });
    renderWithProviders(<ContactForm privacyHref="/privacidad" />);

    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(
      await screen.findByText('Cuéntenos un poco más (al menos 10 caracteres).'),
    ).toBeDefined();
    expect(screen.getByLabelText('¿En qué le podemos ayudar?').getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('links to the privacy policy in the same language', () => {
    renderWithProviders(<ContactForm privacyHref="/privacidad" />);

    expect(screen.getByRole('link', { name: /política de privacidad/ }).getAttribute('href')).toBe(
      '/privacidad',
    );
  });
});
