/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BILLING_API, BILLING_ORGANIZATION, PLANS, SETTINGS, pageOf } from './fixtures';
import { OrganizationsTab } from './organizations-tab';
import { PlansTab } from './plans-tab';
import { SettingsTab } from './settings-tab';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the plans and prices', () => {
  const show = (extra: Parameters<typeof stubApi>[0] = {}) => {
    const fetchMock = stubApi({
      [`${BILLING_API}/plans`]: { status: 200, body: { plans: PLANS } },
      ...extra,
    });
    renderWithProviders(<PlansTab />);
    return fetchMock;
  };

  it('lists every plan with what it includes and what it costs per month', async () => {
    show();

    await screen.findByText('RD$950');
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual([
      '1 usuario · 300 transacciones',
      '3 usuarios · 1000 transacciones',
      '5 usuarios · 3000 transacciones',
      '10 usuarios · 10000 transacciones',
      '20 usuarios · 25000 transacciones',
      '5 usuarios · 3000 transacciones',
    ]);
    expect(within(rows[1]!).getByText('RD$950')).toBeDefined();
    expect(within(rows[5]!).getByText('Socio')).toBeDefined();
    expect(within(rows[5]!).getByText(/30% menos que el precio al público/)).toBeDefined();
  });

  it('says a price change reaches only new subscriptions, before anything is edited', async () => {
    show();

    expect(
      await screen.findByText(/solo alcanza a las organizaciones que se suscriban/),
    ).toBeDefined();
  });

  it('shows who last changed a price and when, and nothing for one never changed', async () => {
    show();

    await screen.findByText('RD$950');
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[1]!).getByText(/ops@billingsoft\.net/)).toBeDefined();
    expect(within(rows[0]!).getByText('—')).toBeDefined();
  });

  it('edits a price: starts from the current one, shows its history, and sends the new one', async () => {
    const edited = PLANS.map((plan) =>
      plan.plan === 'pro' ? { ...plan, monthlyPrice: 1000 } : plan,
    );
    const fetchMock = show({
      [`PUT ${BILLING_API}/plans/pro`]: { status: 200, body: { plans: edited } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Editar precio: Pro' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Precio del plan Pro')).toBeDefined();
    const price = within(dialog).getByLabelText('Precio por mes') as HTMLInputElement;
    expect(price.value).toBe('950');
    expect(within(dialog).getByText('Antes de ITBIS')).toBeDefined();
    // The history, newest first.
    const history = within(within(dialog).getByRole('list')).getAllByRole('listitem');
    expect(history[0]!.textContent).toContain('RD$800 → RD$950');
    expect(history[0]!.textContent).toContain('ops@billingsoft.net');

    fireEvent.change(price, { target: { value: '1000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText(/Precio actualizado/)).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`PUT ${BILLING_API}/plans/pro`);
    expect(sentBody(fetchMock, index)).toEqual({ monthlyPrice: 1000 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the API’s refusal next to the price, and keeps the dialog open', async () => {
    show({
      [`PUT ${BILLING_API}/plans/essential`]: {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los campos.',
            fields: { monthlyPrice: 'El precio no puede ser negativo.' },
          },
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Editar precio: Esencial' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Precio por mes'), { target: { value: '-5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    expect(await within(dialog).findByText('El precio no puede ser negativo.')).toBeDefined();
  });

  it('cannot be saved without a price, and cancelling changes nothing', async () => {
    const fetchMock = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar precio: Max' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Precio por mes'), { target: { value: '' } });
    expect(
      (within(dialog).getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requestsMade(fetchMock).some((request) => request.startsWith('PUT'))).toBe(false);
  });
});

describe('the Organizations tab', () => {
  const LIST = `${BILLING_API}/organizations?page=1`;
  const show = (items = [BILLING_ORGANIZATION], extra: Parameters<typeof stubApi>[0] = {}) => {
    const fetchMock = stubApi({ [LIST]: { status: 200, body: pageOf(items) }, ...extra });
    renderWithProviders(<OrganizationsTab />);
    return fetchMock;
  };

  it('shows what each contracted, its discount, where its charges go and what it owes', async () => {
    show();

    const row = within((await screen.findByText('Hotel Ejemplo SRL')).closest('tr')!);
    expect(row.getByText('131000301')).toBeDefined();
    expect(row.getByText('Pro')).toBeDefined();
    expect(row.getByText('RD$800/mes')).toBeDefined();
    expect(row.getByText('10%')).toBeDefined();
    expect(row.getByText('cobros@hotel.example')).toBeDefined();
    expect(row.getByText('RD$944')).toBeDefined();
    expect(row.getByText('Cobra')).toBeDefined();
  });

  it('says why one is not charged, and when it is paused or inactive', async () => {
    show([
      { ...BILLING_ORGANIZATION, id: 'a', razonSocial: 'A', notCharged: 'trial' },
      { ...BILLING_ORGANIZATION, id: 'b', razonSocial: 'B', notCharged: 'partner_customer' },
      {
        ...BILLING_ORGANIZATION,
        id: 'c',
        razonSocial: 'C',
        notCharged: 'issuer',
        contractedPrice: undefined,
      },
      { ...BILLING_ORGANIZATION, id: 'd', razonSocial: 'D', paused: true },
      { ...BILLING_ORGANIZATION, id: 'e', razonSocial: 'E', isActive: false },
    ]);

    await screen.findByText('A');
    const status = (name: string) => within(screen.getByText(name).closest('tr')!);
    expect(status('A').getByText('En prueba')).toBeDefined();
    expect(status('B').getByText('Cliente de un socio')).toBeDefined();
    expect(status('C').getByText('BillingSoft')).toBeDefined();
    expect(status('D').getByText('En pausa')).toBeDefined();
    expect(status('E').getByText('Inactiva')).toBeDefined();
  });

  it('links each Organization to its own page, where its plan and discount are edited', async () => {
    show();

    const link = await screen.findByRole('link', { name: 'Hotel Ejemplo SRL' });
    expect(link.getAttribute('href')).toBe('/organizaciones/o1');
  });

  it('searches by name or RNC', async () => {
    const fetchMock = show([BILLING_ORGANIZATION], {
      [`${BILLING_API}/organizations?q=hotel&page=1`]: { status: 200, body: pageOf([]) },
    });
    await screen.findByText('Hotel Ejemplo SRL');

    fireEvent.change(screen.getByLabelText('Buscar por nombre o RNC'), {
      target: { value: 'hotel' },
    });

    expect(await screen.findByText('Ninguna organización coincide.')).toBeDefined();
    expect(requestsMade(fetchMock).at(-1)).toBe(`GET ${BILLING_API}/organizations?q=hotel&page=1`);
  });

  it('edits where charges go and whether the monthly run charges it', async () => {
    const fetchMock = show([BILLING_ORGANIZATION], {
      [`PATCH ${BILLING_API}/organizations/o1`]: {
        status: 200,
        body: {
          organization: {
            ...BILLING_ORGANIZATION,
            paused: true,
            billingEmail: 'nuevo@hotel.example',
          },
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Editar cobro' }));
    const dialog = await screen.findByRole('dialog');
    const email = within(dialog).getByLabelText('Correo de cobro') as HTMLInputElement;
    expect(email.value).toBe('cobros@hotel.example');
    expect(
      (
        within(dialog).getByRole('checkbox', {
          name: 'Pausar el cobro mensual',
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);

    fireEvent.change(email, { target: { value: 'nuevo@hotel.example' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Pausar el cobro mensual' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Cobro actualizado.')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`PATCH ${BILLING_API}/organizations/o1`);
    expect(sentBody(fetchMock, index)).toEqual({
      billingEmail: 'nuevo@hotel.example',
      paused: true,
      manual: true,
    });
  });

  it('shows the API’s refusal of an email next to it', async () => {
    show([BILLING_ORGANIZATION], {
      [`PATCH ${BILLING_API}/organizations/o1`]: {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise.',
            fields: { billingEmail: 'Ingrese un correo válido.' },
          },
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Editar cobro' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    expect(await within(dialog).findByText('Ingrese un correo válido.')).toBeDefined();
  });
});

describe('the settings', () => {
  const show = (extra: Parameters<typeof stubApi>[0] = {}, settings = SETTINGS) => {
    const fetchMock = stubApi({
      [`${BILLING_API}/settings`]: { status: 200, body: settings },
      ...extra,
    });
    renderWithProviders(<SettingsTab />);
    return fetchMock;
  };

  it('starts from what is saved: the tax, the days to pay, who is told and how to pay', async () => {
    show();

    expect(
      ((await screen.findByLabelText('Impuesto de los cobros')) as HTMLSelectElement).value,
    ).toBe('itbis18');
    expect((screen.getByLabelText('Días para pagar un cobro') as HTMLInputElement).value).toBe(
      '10',
    );
    expect((screen.getByLabelText('Correo para avisos de e-CF') as HTMLInputElement).value).toBe(
      'contabilidad@billingsoft.net',
    );
    expect((screen.getByLabelText(/Cómo pagar/) as HTMLTextAreaElement).value).toBe(
      'Banco Popular, cuenta 123',
    );
    expect(screen.getByText(/están exentos de ITBIS/)).toBeDefined();
  });

  it('saves what was changed, and says so', async () => {
    const fetchMock = show({
      [`PUT ${BILLING_API}/settings`]: {
        status: 200,
        body: { ...SETTINGS, settings: { ...SETTINGS.settings, tax: 'exempt', dueDays: 15 } },
      },
    });
    fireEvent.change(await screen.findByLabelText('Impuesto de los cobros'), {
      target: { value: 'exempt' },
    });
    fireEvent.change(screen.getByLabelText('Días para pagar un cobro'), {
      target: { value: '15' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Configuración guardada.')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`PUT ${BILLING_API}/settings`);
    expect(sentBody(fetchMock, index)).toEqual({
      tax: 'exempt',
      dueDays: 15,
      notifyEmail: 'contabilidad@billingsoft.net',
      paymentInstructions: 'Banco Popular, cuenta 123',
      receiptPhone: '809-555-0100',
      cardFeePercent: 4.9,
      cardFeeFixed: 24,
    });
  });

  it('asks for the mobile number the receipt of a transfer is sent to, and saves it', async () => {
    const fetchMock = show({
      [`PUT ${BILLING_API}/settings`]: { status: 200, body: SETTINGS },
    });
    fireEvent.change(await screen.findByLabelText('Móvil para enviar el comprobante'), {
      target: { value: '829-555-0199' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByText('Configuración guardada.');
    const index = requestsMade(fetchMock).indexOf(`PUT ${BILLING_API}/settings`);
    expect(sentBody(fetchMock, index)).toMatchObject({ receiptPhone: '829-555-0199' });
  });

  it('shows the API’s refusal next to the field', async () => {
    show({
      [`PUT ${BILLING_API}/settings`]: {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise.',
            fields: { dueDays: 'Máximo 90 días.' },
          },
        },
      },
    });
    fireEvent.change(await screen.findByLabelText('Días para pagar un cobro'), {
      target: { value: '120' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Máximo 90 días.')).toBeDefined();
  });

  it('says the issuing Organization is ready, by name and RNC', async () => {
    show();

    const section = within((await screen.findByText('Organización emisora')).closest('section')!);
    expect(section.getByText('Lista para emitir')).toBeDefined();
    expect(section.getByText('BillingSoft SRL')).toBeDefined();
    expect(section.getByText(/RNC: 131000099/)).toBeDefined();
    expect(section.getByText('Los e-CF de los pagos se emiten desde aquí.')).toBeDefined();
  });

  it.each([
    ['not_configured', 'Sin configurar', /configure DGII_DIRECTORY_RNC/],
    ['not_found', 'No encontrada', /Ninguna organización tiene ese RNC/],
    ['inactive', 'Desactivada', /Reactívela/],
    ['not_production', 'Aún no está en producción', /ambiente de producción de la DGII/],
    ['no_certificate', 'Sin certificado vigente', /Suba el certificado digital/],
  ] as const)('says what to do when the issuer is %s', async (state, label, help) => {
    show({}, { ...SETTINGS, issuer: { state, rnc: null, organization: null } });

    const section = within((await screen.findByText('Organización emisora')).closest('section')!);
    expect(section.getByText(label)).toBeDefined();
    expect(section.getByText(help)).toBeDefined();
  });

  it('says why when the settings cannot be read', async () => {
    stubApi({ [`${BILLING_API}/settings`]: { status: 503 } });
    renderWithProviders(<SettingsTab />);

    expect(await screen.findByRole('alert')).toBeDefined();
  });
});

describe('HandyPay events that need a person', () => {
  it('lets an operator mark one as reviewed, and it leaves the list', async () => {
    let reviewed = false;
    const fetchMock = stubApi({
      [`${BILLING_API}/settings`]: { status: 200, body: SETTINGS },
      [`${BILLING_API}/collections/health`]: {
        status: 200,
        body: { enabled: true, mode: 'test', account: null, webhook: null, problems: [] },
      },
      [`${BILLING_API}/collections/events`]: () => ({
        status: 200,
        body: {
          items: reviewed
            ? []
            : [
                {
                  id: 'ev1',
                  eventId: 'evt_1',
                  type: 'checkout.session.completed',
                  status: 'unmatched',
                  problem: 'El pago nombra una compra inválida.',
                  attempts: 1,
                  receivedAt: '2026-11-18T01:17:54.000Z',
                },
              ],
        },
      }),
      [`POST ${BILLING_API}/collections/events/ev1/review`]: () => {
        reviewed = true;
        return { status: 204 };
      },
    });
    renderWithProviders(<SettingsTab />);

    fireEvent.click(await screen.findByRole('button', { name: 'Marcar como revisado' }));

    expect(await screen.findByText('No hay eventos pendientes de revisar.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/collections/events/ev1/review`);
  });
});
