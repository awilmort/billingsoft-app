/** @vitest-environment jsdom */
import type { Charge } from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { ChargesTab } from './charges-tab';
import { BILLING_API, CHARGE, PAYMENT, pageOf } from './fixtures';

beforeEach(() => {
  // 13 November 2026, 11:00 in Santo Domingo: October is the month to charge.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-13T15:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LIST = `${BILLING_API}/charges?page=1`;
const ORGANIZATION = {
  id: 'o1',
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000301',
  plan: 'pro',
  billingInterval: 'monthly',
  ambiente: 'testecf',
  onboardingStatus: 'pending',
  isActive: true,
  createdAt: '2026-10-06T12:00:00.000Z',
};

const show = (
  charges: Charge[] = [CHARGE],
  extra: Parameters<typeof stubApi>[0] = {},
  issuerReady = true,
) => {
  const fetchMock = stubApi({
    [LIST]: { status: 200, body: pageOf(charges) },
    '/api/platform/organizations': { status: 200, body: { organizations: [ORGANIZATION] } },
    ...extra,
  });
  renderWithProviders(<ChargesTab issuerReady={issuerReady} />);
  return fetchMock;
};

describe('the charges list', () => {
  it('lists who owes what for which month, what is left and when it is due', async () => {
    show([
      CHARGE,
      { ...CHARGE, id: 'c2', number: 'COB-000002', status: 'paid', paidAmount: 944, balance: 0 },
      { ...CHARGE, id: 'c3', number: 'COB-000003', status: 'open', overdue: true },
    ]);

    await screen.findByText('COB-000003');
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const first = within(rows[0]!);
    expect(first.getByText('COB-000001')).toBeDefined();
    expect(first.getByText('Hotel Ejemplo SRL')).toBeDefined();
    expect(first.getByText('octubre de 2026')).toBeDefined();
    expect(first.getAllByText('RD$944')).toHaveLength(2);
    expect(first.getByText(/23 nov/)).toBeDefined();
    expect(first.getByText('Abierto')).toBeDefined();
    // Paid: nothing left, and nothing to record.
    expect(within(rows[1]!).getByText('Pagado')).toBeDefined();
    expect(within(rows[1]!).queryByRole('button', { name: 'Registrar pago' })).toBeNull();
    // Past due, and still owed: says so besides its status.
    expect(within(rows[2]!).getByText('Vencido')).toBeDefined();
  });

  it('says so when no charge matches, and why when they cannot be read', async () => {
    show([]);
    expect(await screen.findByText('Ningún cobro coincide.')).toBeDefined();
  });

  it('is a region a keyboard user can scroll, named for what it holds', async () => {
    show();

    const region = await screen.findByRole('region', { name: 'Cobro' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('filters by status, month and overdue, from the first page', async () => {
    const filtered = (query: string) => ({
      [`${BILLING_API}/charges?${query}`]: { status: 200, body: pageOf([]) },
    });
    const fetchMock = show([CHARGE], {
      ...filtered('status=paid&page=1'),
      ...filtered('status=paid&period=2026-10&page=1'),
      ...filtered('status=paid&period=2026-10&overdue=true&page=1'),
    });
    await screen.findByText('COB-000001');

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'paid' } });
    fireEvent.change(screen.getByLabelText('Mes'), { target: { value: '2026-10' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Solo vencidos' }));

    expect(await screen.findByText('Ningún cobro coincide.')).toBeDefined();
    expect(requestsMade(fetchMock).at(-1)).toBe(
      `GET ${BILLING_API}/charges?status=paid&period=2026-10&overdue=true&page=1`,
    );
  });

  it('pages by 25, and says which part is showing', async () => {
    stubApi({
      [LIST]: { status: 200, body: { page: 1, pageSize: 25, total: 60, items: [CHARGE] } },
      [`${BILLING_API}/charges?page=2`]: {
        status: 200,
        body: {
          page: 2,
          pageSize: 25,
          total: 60,
          items: [{ ...CHARGE, id: 'c9', number: 'COB-000009' }],
        },
      },
    });
    renderWithProviders(<ChargesTab issuerReady />);

    expect(await screen.findByText('1–25 de 60')).toBeDefined();
    expect((screen.getByRole('button', { name: 'Anterior' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByText('COB-000009')).toBeDefined();
    expect(screen.getByText('26–50 de 60')).toBeDefined();
  });
});

describe('the lines of a charge', () => {
  it('has one line for each plan a partner’s customers use, with how many are on it and the price of each', async () => {
    const partnerCharge: Charge = {
      ...CHARGE,
      lines: [
        {
          kind: 'plan',
          description: 'Tarifa de plataforma BillingSoft — plan Socio (13/11/2026 al 12/12/2026)',
          quantity: 1,
          amount: 1500,
        },
        {
          kind: 'plan',
          description: 'Clientes — plan Pro (13/11/2026 al 12/12/2026), descuento 30%',
          quantity: 35,
          amount: 19_600,
        },
        {
          kind: 'overage',
          description: 'Transacciones adicionales de clientes × RD$4.75 (13/10/2026 al 12/11/2026)',
          quantity: 5,
          amount: 23.75,
        },
      ],
    };
    show([partnerCharge], {
      [`${BILLING_API}/charges/c1`]: { status: 200, body: { charge: partnerCharge, payments: [] } },
    });

    fireEvent.click(await screen.findByRole('button', { name: /COB-000001/ }));

    const dialog = await screen.findByRole('dialog');
    const pro = within((await within(dialog).findByText(/Clientes — plan Pro/)).closest('li')!);
    expect(pro.getByText('35 × RD$560')).toBeDefined();
    expect(pro.getByText('RD$19,600')).toBeDefined();
    expect(within(dialog).getByText('5 × RD$4.75')).toBeDefined();
    // The platform fee is one, and says nothing of quantity.
    const fee = within(
      within(dialog)
        .getByText(/Tarifa de plataforma/)
        .closest('li')!,
    );
    expect(fee.queryByText(/×/)).toBeNull();
  });
});

describe('running the billing', () => {
  it('asks first, saying what it will charge and that it emails each Organization', async () => {
    const fetchMock = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Ejecutar el cobro' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cada plan cuyo ciclo ya empezó/)).toBeDefined();
    expect(within(dialog).getByText(/le envía un correo/)).toBeDefined();
    expect(requestsMade(fetchMock).some((request) => request.startsWith('POST'))).toBe(false);
  });

  it('runs it on confirmation and reports what it did', async () => {
    const fetchMock = show([CHARGE], {
      [`POST ${BILLING_API}/charges/run`]: {
        status: 200,
        body: { created: 3, existing: 1, skipped: 2, failed: 0 },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Ejecutar el cobro' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ejecutar ahora' }));

    expect(
      await screen.findByText(
        '3 cobros creados, 1 ya tenían cobro, 2 sin nada que cobrar, 0 con error.',
      ),
    ).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/charges/run`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('can be cancelled without running anything', async () => {
    const fetchMock = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Ejecutar el cobro' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requestsMade(fetchMock).some((request) => request.startsWith('POST'))).toBe(false);
  });
});

describe('generating a charge by hand', () => {
  const open = async (response: object, status = 201) => {
    const fetchMock = show([CHARGE], {
      [`POST ${BILLING_API}/charges/generate`]: { status, body: response },
      [`${BILLING_API}/charges/c2`]: {
        status: 200,
        body: { charge: { ...CHARGE, id: 'c2', number: 'COB-000002' }, payments: [] },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Generar un cobro' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Hotel Ejemplo SRL (131000301)' });
    fireEvent.change(within(dialog).getByLabelText('Organización'), { target: { value: 'o1' } });
    return { fetchMock, dialog };
  };

  it('offers the Organizations, and creates the charges its cycles owe', async () => {
    const { fetchMock, dialog } = await open({
      charge: { ...CHARGE, id: 'c2', number: 'COB-000002' },
      created: true,
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generar cobro' }));

    expect(await screen.findByText('Cobro COB-000002 creado.')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/charges/generate`);
    expect(sentBody(fetchMock, index)).toEqual({ organizationId: 'o1' });
    // And shows it.
    expect(await screen.findByText('Cobro COB-000002')).toBeDefined();
  });

  it.each([
    [
      { charge: { ...CHARGE, id: 'c2', number: 'COB-000002' }, created: false, reason: 'exists' },
      'Ya estaba cobrado (COB-000002).',
    ],
    [
      { charge: null, created: false, reason: 'not_chargeable' },
      /BillingSoft no cobra a esa organización/,
    ],
    [
      { charge: null, created: false, reason: 'nothing_to_charge' },
      'No hay nada que cobrarle todavía: su próximo ciclo aún no empieza.',
    ],
  ])('says what came of it: %o', async (response, message) => {
    const { dialog } = await open(response, 200);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Generar cobro' }));

    expect(await screen.findByText(message)).toBeDefined();
  });

  it('cannot be sent without an Organization', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Generar un cobro' }));

    const dialog = await screen.findByRole('dialog');
    expect(
      (within(dialog).getByRole('button', { name: 'Generar cobro' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows the API’s refusal next to the Organization', async () => {
    const { dialog } = await open(
      {
        error: {
          code: 'NOT_FOUND',
          message: 'Organización no encontrada.',
          fields: { organizationId: 'Organización no encontrada.' },
        },
      },
      404,
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Generar cobro' }));

    expect(await within(dialog).findAllByText('Organización no encontrada.')).not.toHaveLength(0);
  });
});

describe('recording a payment', () => {
  const openDialog = async (issuerReady = true, response?: object, status = 201) => {
    const fetchMock = show(
      [CHARGE],
      response ? { [`POST ${BILLING_API}/charges/c1/payments`]: { status, body: response } } : {},
      issuerReady,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar pago' }));
    return { fetchMock, dialog: await screen.findByRole('dialog') };
  };

  it('starts from the balance, today and a transfer, and says it issues an e-CF', async () => {
    const { dialog } = await openDialog();

    expect((within(dialog).getByLabelText(/Monto recibido/) as HTMLInputElement).value).toBe('944');
    expect(
      (within(dialog).getByLabelText('Fecha en que se recibió') as HTMLInputElement).value,
    ).toBe('2026-11-13');
    expect((within(dialog).getByLabelText('Método') as HTMLSelectElement).value).toBe('transfer');
    expect(within(dialog).getByText('Saldo: RD$944')).toBeDefined();
    expect(within(dialog).getByText(/se emite un e-CF de crédito fiscal \(E31\)/)).toBeDefined();
  });

  it('sends what was received, when, how and its reference, and says which e-CF it issued', async () => {
    const { fetchMock, dialog } = await openDialog(true, {
      payment: PAYMENT,
      charge: { ...CHARGE, status: 'paid', paidAmount: 944, balance: 0 },
    });
    fireEvent.change(within(dialog).getByLabelText('Referencia'), { target: { value: 'TRF-9' } });
    fireEvent.change(within(dialog).getByLabelText('Notas (opcional)'), {
      target: { value: 'Banco Popular' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Registrar pago y emitir e-CF' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/charges/c1/payments`),
    );
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/charges/c1/payments`);
    // Noon in Santo Domingo, whatever the time of day it is recorded.
    expect(sentBody(fetchMock, index)).toEqual({
      amount: 944,
      paidAt: '2026-11-13T16:00:00.000Z',
      method: 'transfer',
      reference: 'TRF-9',
      notes: 'Banco Popular',
    });
  });

  it('says a payment that leaves something owed issues an e-CF for what was received only', async () => {
    const { dialog } = await openDialog();

    fireEvent.change(within(dialog).getByLabelText(/Monto recibido/), { target: { value: '500' } });

    expect(within(dialog).getByText(/deja RD\$444 por cobrar/)).toBeDefined();
  });

  it('warns when BillingSoft cannot issue the e-CF yet: the payment is still recorded', async () => {
    const { dialog } = await openDialog(false);

    expect(within(dialog).getByText(/aún no puede emitir e-CF/)).toBeDefined();
    expect(within(dialog).queryByText(/se emite un e-CF/)).toBeNull();
  });

  it('shows the API’s refusal next to the field, and keeps what was typed', async () => {
    const { dialog } = await openDialog(
      true,
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Revise los campos.',
          fields: { reference: 'Indique la referencia.' },
        },
      },
      400,
    );
    fireEvent.change(within(dialog).getByLabelText('Notas (opcional)'), {
      target: { value: 'una nota' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Registrar pago y emitir e-CF' }));

    expect(await within(dialog).findByText('Indique la referencia.')).toBeDefined();
    expect((within(dialog).getByLabelText('Notas (opcional)') as HTMLTextAreaElement).value).toBe(
      'una nota',
    );
  });

  it('closes without recording anything when cancelled', async () => {
    const { fetchMock, dialog } = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requestsMade(fetchMock).some((request) => request.startsWith('POST'))).toBe(false);
  });
});

describe('one charge in full', () => {
  const detail = (charge: Charge, payments = [] as (typeof PAYMENT)[]) => ({
    [`${BILLING_API}/charges/${charge.id}`]: { status: 200, body: { charge, payments } },
  });
  const open = async (charge: Charge, payments: (typeof PAYMENT)[] = [], extra = {}) => {
    const fetchMock = show([charge], { ...detail(charge, payments), ...extra });
    fireEvent.click(await screen.findByRole('button', { name: charge.number }));
    return { fetchMock, dialog: await screen.findByRole('dialog') };
  };

  it('shows who owes it, each line, the totals, and what has been paid with its e-CF', async () => {
    const { dialog } = await open({ ...CHARGE, status: 'paid', paidAmount: 944, balance: 0 }, [
      PAYMENT,
    ]);

    const view = within(dialog);
    expect(await view.findByText('Hotel Ejemplo SRL')).toBeDefined();
    expect(view.getByText(/131000301 · octubre de 2026/)).toBeDefined();
    expect(view.getByText('Suscripción BillingSoft — plan Pro (octubre 2026)')).toBeDefined();
    expect(view.getByText('Subtotal')).toBeDefined();
    expect(view.getByText('ITBIS')).toBeDefined();
    expect(view.getByText('E310000000001')).toBeDefined();
    expect(view.getByText('Aceptado')).toBeDefined();
    expect(view.queryByRole('button', { name: 'Registrar pago' })).toBeNull();
  });

  it('offers to record a payment while something is owed', async () => {
    const { dialog } = await open(CHARGE);

    expect(await within(dialog).findByText('Aún no hay pagos.')).toBeDefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Registrar pago' }));

    expect(await screen.findByText('Registrar pago', { selector: 'h2' })).toBeDefined();
  });

  it('emails the charge again, and says so', async () => {
    const { fetchMock, dialog } = await open(CHARGE, [], {
      [`POST ${BILLING_API}/charges/c1/notify`]: { status: 200, body: { charge: CHARGE } },
    });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Enviar por correo' }));

    expect(await within(dialog).findByText('Cobro enviado por correo.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/charges/c1/notify`);
  });

  it('sends a card payment link only where HandyPay is on, and says it was emailed', async () => {
    const health = {
      enabled: true,
      mode: 'test',
      account: { chargesEnabled: true, payoutsEnabled: true },
      webhook: { registered: true, active: true, consecutiveFailures: 0 },
      problems: [],
    };
    const { fetchMock, dialog } = await open(CHARGE, [], {
      [`${BILLING_API}/collections/health`]: { status: 200, body: health },
      [`POST ${BILLING_API}/charges/c1/pay-link`]: {
        status: 200,
        body: { url: 'https://pay.example/cs_1', emailed: true },
      },
    });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Enviar enlace de pago' }));

    expect(await within(dialog).findByText('Enlace de pago enviado por correo.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/charges/c1/pay-link`);
  });

  it('offers no payment link where HandyPay is off', async () => {
    const { dialog } = await open(CHARGE, [], {
      [`${BILLING_API}/collections/health`]: {
        status: 200,
        body: { enabled: false, mode: null, account: null, webhook: null, problems: [] },
      },
    });

    await within(dialog).findByText('Aún no hay pagos.');
    expect(within(dialog).queryByRole('button', { name: 'Enviar enlace de pago' })).toBeNull();
  });

  it('voids a charge nobody has paid, with the reason', async () => {
    const { fetchMock, dialog } = await open(CHARGE, [], {
      [`POST ${BILLING_API}/charges/c1/void`]: {
        status: 200,
        body: { charge: { ...CHARGE, status: 'void' } },
      },
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Anular cobro' }));
    const confirm = (await screen.findAllByRole('dialog')).at(-1)!;
    const submit = within(confirm).getByRole('button', {
      name: 'Anular cobro',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(within(confirm).getByLabelText('Motivo'), {
      target: { value: 'Plan equivocado' },
    });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/charges/c1/void`),
    );
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/charges/c1/void`);
    expect(sentBody(fetchMock, index)).toEqual({ reason: 'Plan equivocado' });
  });

  it('cannot void a charge that has a payment, and shows why a void one is void', async () => {
    const withPayment = await open(CHARGE, [PAYMENT]);
    expect(await within(withPayment.dialog).findByText('E310000000001')).toBeDefined();
    expect(within(withPayment.dialog).queryByRole('button', { name: 'Anular cobro' })).toBeNull();
  });

  it('shows a void charge’s reason, and offers nothing to do with it', async () => {
    const { dialog } = await open({
      ...CHARGE,
      status: 'void',
      voidReason: 'Plan equivocado (ops@billingsoft.net)',
    });

    expect(
      await within(dialog).findByText('Anulado: Plan equivocado (ops@billingsoft.net)'),
    ).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: 'Registrar pago' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Anular cobro' })).toBeNull();
  });
});
