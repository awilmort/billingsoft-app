/** @vitest-environment jsdom */
import { planCatalog } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { signupMessages } from '@/lib/signup-messages';
import es from '@/messages/es.json';
import { renderWithProviders } from '@/test/render';
import { NextIntlClientProvider } from 'next-intl';
import { render as renderBare } from '@testing-library/react';
import { SignupForm } from './signup-form';

let query = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
}));

beforeEach(() => {
  query = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fillBusiness() {
  for (const [label, value] of Object.entries({
    'Razón social': 'Hotel Ejemplo SRL',
    RNC: '131000001',
    Dirección: 'Calle El Conde 1, Santo Domingo',
    'Su nombre': 'Ana Pérez',
    'Su correo': 'ana@hotel.example',
  })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

const render = (catalog = planCatalog()) =>
  renderWithProviders(
    <SignupForm termsHref="/terminos" privacyHref="/privacidad" catalog={catalog} />,
  );

describe('SignupForm in the marketing site', () => {
  it('has every string it reads when only the page’s messages reach the browser, terms dialog included', () => {
    const missing: string[] = [];
    renderBare(
      <NextIntlClientProvider
        locale="es"
        messages={signupMessages(es)}
        onError={(error) => missing.push(error.message)}
      >
        <SignupForm termsHref="/terminos" privacyHref="/privacidad" catalog={planCatalog()} />
      </NextIntlClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Leer los términos y condiciones' }));

    expect(screen.getByRole('dialog', { name: 'Términos y condiciones' })).toBeTruthy();
    expect(missing).toEqual([]);
  });
});

describe('SignupForm', () => {
  it('names each plan and period with the price it costs now: an operator’s edit', () => {
    render(
      planCatalog({
        essential: 500,
        pro: 1000,
        max: 2000,
        business: 5000,
        scale: 12_500,
        partner: 2500,
      }),
    );

    const plans = within(screen.getByLabelText('Plan')).getAllByRole('option');
    expect(plans.map((option) => option.textContent)).toEqual([
      'Esencial · RD$500/mes',
      'Pro · RD$1,000/mes',
      'Max · RD$2,000/mes',
      'Business · RD$5,000/mes',
      'Scale · RD$12,500/mes',
    ]);
    fireEvent.change(screen.getByLabelText('Plan'), { target: { value: 'pro' } });
    const periods = within(screen.getByLabelText(/Pago al terminar/)).getAllByRole('option');
    expect(periods.map((option) => option.textContent)).toEqual([
      'Mensual · RD$1,000',
      'Anual · RD$10,800',
    ]);
  });

  it('starts on the plan and interval the pricing page chose', () => {
    query = 'plan=max&interval=annual';
    render();

    expect((screen.getByLabelText('Plan') as HTMLSelectElement).value).toBe('max');
    expect((screen.getByLabelText(/Pago al terminar/) as HTMLSelectElement).value).toBe('annual');
  });

  it.each(['', 'plan=custom', 'plan=standard&interval=weekly'])(
    'starts on Esencial, monthly, for %j',
    (search) => {
      query = search;
      render();

      expect((screen.getByLabelText('Plan') as HTMLSelectElement).value).toBe('essential');
      expect((screen.getByLabelText(/Pago al terminar/) as HTMLSelectElement).value).toBe(
        'monthly',
      );
    },
  );

  it('shows each plan’s price, and the interval’s price for the plan chosen', () => {
    query = 'plan=pro';
    render();

    const plans = Array.from((screen.getByLabelText('Plan') as HTMLSelectElement).options).map(
      (option) => option.text,
    );
    expect(plans).toEqual([
      'Esencial · RD$475/mes',
      'Pro · RD$800/mes',
      'Max · RD$1,500/mes',
      'Business · RD$4,500/mes',
      'Scale · RD$10,000/mes',
    ]);
    const intervals = Array.from(
      (screen.getByLabelText(/Pago al terminar/) as HTMLSelectElement).options,
    ).map((option) => option.text);
    expect(intervals).toEqual(['Mensual · RD$800', 'Anual · RD$8,640']);
  });

  it('creates the trial and tells the person where the link to choose a password went', async () => {
    query = 'plan=pro&interval=annual';
    const fetchMock = stubApi({
      'POST /api/signup': { status: 201, body: { email: 'ana@hotel.example' } },
    });
    render();

    fillBusiness();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Comenzar mi prueba gratis' }));

    expect((await screen.findByRole('status')).textContent).toBe(
      'Revise su correo: enviamos a ana@hotel.example el enlace para elegir su contraseña y entrar a BillingSoft. Su prueba dura 15 días.',
    );
    expect(sentBody(fetchMock)).toEqual({
      razonSocial: 'Hotel Ejemplo SRL',
      rnc: '131000001',
      address: 'Calle El Conde 1, Santo Domingo',
      plan: 'pro',
      billingInterval: 'annual',
      acceptTerms: true,
      admin: { name: 'Ana Pérez', email: 'ana@hotel.example' },
    });
  });

  it('cannot start the trial without accepting the terms and conditions, which it never ticks for the person', async () => {
    const fetchMock = stubApi({
      'POST /api/signup': { status: 201, body: { email: 'ana@hotel.example' } },
    });
    render();
    fillBusiness();

    const box = screen.getByRole('checkbox') as HTMLInputElement;
    const submit = screen.getByRole('button', {
      name: 'Comenzar mi prueba gratis',
    }) as HTMLButtonElement;
    expect(box.checked).toBe(false);
    expect(submit.disabled).toBe(true);
    expect(screen.getByText(/se renueva automáticamente/)).toBeDefined();

    fireEvent.click(box);
    expect(submit.disabled).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the API’s errors next to their fields, the administrator’s included', async () => {
    stubApi({
      'POST /api/signup': {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: 'Ya existe una organización con ese RNC.',
            fields: {
              rnc: 'Ya existe una organización con ese RNC.',
              'admin.email': 'Ya tiene cuenta.',
            },
          },
        },
      },
    });
    render();

    fillBusiness();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Comenzar mi prueba gratis' }));

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByLabelText('RNC').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText(/Su correo/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('links the terms and the privacy policy', () => {
    render();

    expect(screen.getByRole('link', { name: 'Términos del servicio' }).getAttribute('href')).toBe(
      '/terminos',
    );
    expect(screen.getByRole('link', { name: 'Política de privacidad' }).getAttribute('href')).toBe(
      '/privacidad',
    );
  });

  it('sends nothing while the form has mistakes, and names each one on its field', async () => {
    const fetchMock = stubApi({});
    render();

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Comenzar mi prueba gratis' }));

    expect(await screen.findByText(/El RNC debe tener 9 dígitos/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    // A mailbox that is only a throwaway inbox is refused before anything is sent as well.
    fillBusiness();
    fireEvent.change(screen.getByLabelText('Su correo'), { target: { value: 'x@mailinator.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comenzar mi prueba gratis' }));
    expect(await screen.findByText(/correos temporales no están permitidos/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
