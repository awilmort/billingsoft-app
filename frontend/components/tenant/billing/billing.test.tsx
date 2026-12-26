/** @vitest-environment jsdom */
import type { Customer, DocumentDetail as Detail } from '@billingsoft/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, type StubResponse } from '@/test/api-stub';
import { FakeEventSource } from '@/test/event-source';
import { renderAsTenantPage } from '@/test/render';
import { DocumentDetail, DocumentsList } from './documents';
import { InvoiceForm } from './invoice-form';
import { SequencesView } from './sequences-view';

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

beforeEach(() => {
  router.push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (label: string, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index]!, { target: { value } });

/** The texts of the options of the select labelled `label`. */
const optionsOf = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole('option')
    .map((option) => option.textContent);

const HOTEL: Customer = {
  id: '0123456789abcdef01234567',
  name: 'Hotel Ejemplo, S.A.',
  rnc: '101000002',
  isActive: true,
};
const ZETA: Customer = { id: '0123456789abcdef01234569', name: 'Zeta, S.R.L.', isActive: true };

const customerList = (customers: Customer[]): StubResponse => ({
  status: 200,
  body: { customers, page: 1, pageSize: 25, total: customers.length },
});
const ACTIVE_CUSTOMERS = '/api/customers?page=1&status=active';

const DOCUMENT: Detail = {
  id: '0123456789abcdef0123456a',
  type: '31',
  encf: 'E310000000001',
  issuedOn: '2026-10-22',
  buyerName: 'Hotel Ejemplo, S.A.',
  buyerRnc: '101000002',
  total: '2950.00',
  status: 'in_process',
  createdAt: '2026-10-22T14:05:09.000Z',
  securityCode: 'Ab3x9Q',
  fileName: '131000001E310000000001.xml',
  submissions: [
    {
      route: 'ecf',
      trackId: 'track-1',
      status: 'in_process',
      messages: [],
      submittedAt: '2026-10-22T14:05:10.000Z',
    },
  ],
  incomeType: '01',
  lines: [
    {
      name: 'Suscripción mensual BillingSoft',
      kind: 'service',
      quantity: '1.00',
      unitPrice: '2500.00',
      tax: 'itbis18',
    },
  ],
  notes: [],
  creditable: '2950.00',
  adjustments: [],
  totals: { taxed: '2500.00', itbis: '450.00', total: '2950.00' },
};
const DOCUMENT_PATH = `/api/documents/${DOCUMENT.id}`;

const listOf = (documents: Detail[], total = documents.length): StubResponse => ({
  status: 200,
  body: { documents, page: 1, pageSize: 25, total },
});

/** How many times the documents' first page was read. */
const listReads = (fetchMock: ReturnType<typeof stubApi>) =>
  requestsMade(fetchMock).filter((request) => request === 'GET /api/documents?page=1').length;

const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

describe('InvoiceForm', () => {
  it('issues the invoice the user filled in, then opens it', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': { status: 201, body: { document: DOCUMENT } },
    });
    renderAsTenantPage(<InvoiceForm />);

    await screen.findByRole('option', { name: 'Hotel Ejemplo, S.A. · RNC 101000002' });
    type('Cliente', HOTEL.id);
    type('Forma de pago', 'credit');
    type('Fecha límite de pago', '2026-11-21');
    type('Descripción', 'Suscripción mensual BillingSoft');
    type('Precio unitario (sin ITBIS)', '2500');
    fireEvent.click(screen.getByRole('button', { name: 'Agregar línea' }));
    type('Descripción', 'Usuarios adicionales', 1);
    type('Cantidad', '3', 1);
    type('Precio unitario (sin ITBIS)', '333.3333', 1);
    type('Impuesto', 'exempt', 1);
    submit();

    await vi.waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(`/comprobantes/${DOCUMENT.id}`),
    );
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toEqual({
      type: '31',
      customerId: HOTEL.id,
      incomeType: '01',
      payment: { type: 'credit', dueOn: '2026-11-21' },
      pricesIncludeTax: false,
      adjustments: [],
      lines: [
        {
          name: 'Suscripción mensual BillingSoft',
          kind: 'service',
          quantity: '1',
          unitPrice: '2500',
          tax: 'itbis18',
          legalTip: false,
        },
        {
          name: 'Usuarios adicionales',
          kind: 'service',
          quantity: '3',
          unitPrice: '333.3333',
          tax: 'exempt',
          legalTip: false,
        },
      ],
    });
  });

  it('names what the API would refuse next to its field, before sending anything', async () => {
    const fetchMock = stubApi({ [ACTIVE_CUSTOMERS]: customerList([HOTEL]) });
    renderAsTenantPage(<InvoiceForm />);

    await screen.findByRole('option', { name: /Hotel Ejemplo/ });
    type('Cantidad', '0');
    submit();

    expect(await screen.findByText('Seleccione un cliente.')).toBeDefined();
    expect(screen.getByText('Ingrese la descripción del producto o servicio.')).toBeDefined();
    expect(screen.getByText('La cantidad debe ser mayor que cero.')).toBeDefined();
    expect(screen.getByLabelText('Precio unitario (sin ITBIS)').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(requestsMade(fetchMock)).not.toContain('POST /api/invoices');
  });

  it('shows the API’s refusals next to the fields they concern', async () => {
    stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: {
              customerId: 'Este cliente está inactivo: reactívelo o elija otro.',
              'lines.0.unitPrice': 'Ingrese un precio con hasta 4 decimales.',
            },
          },
        },
      },
    });
    renderAsTenantPage(<InvoiceForm />);

    await screen.findByRole('option', { name: /Hotel Ejemplo/ });
    type('Cliente', HOTEL.id);
    type('Descripción', 'Suscripción');
    type('Precio unitario (sin ITBIS)', '2500');
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe('Revise los datos ingresados.');
    expect(screen.getByText('Este cliente está inactivo: reactívelo o elija otro.')).toBeDefined();
    expect(screen.getByText('Ingrese un precio con hasta 4 decimales.')).toBeDefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('asks a minor expense for no customer, income type or credit, only exempt lines', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': { status: 201, body: { document: { ...DOCUMENT, type: '43' } } },
    });
    renderAsTenantPage(<InvoiceForm />);

    type('Tipo de comprobante', '43');

    expect(screen.queryByLabelText('Cliente')).toBeNull();
    expect(screen.queryByLabelText('Tipo de ingreso')).toBeNull();
    expect(optionsOf('Forma de pago')).toEqual(['Contado', 'Gratuito']);
    expect(optionsOf('Impuesto')).toEqual(['Exento']);
    expect(screen.queryByLabelText('ITBIS retenido')).toBeNull();
    type('Descripción', 'Peaje');
    type('Precio unitario (sin ITBIS)', '100');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toEqual({
      type: '43',
      payment: { type: 'cash' },
      adjustments: [],
      lines: [{ name: 'Peaje', kind: 'service', quantity: '1', unitPrice: '100', tax: 'exempt' }],
    });
  });

  it('issues a consumer invoice to a final consumer, with no customer', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': { status: 201, body: { document: { ...DOCUMENT, type: '32' } } },
    });
    renderAsTenantPage(<InvoiceForm />);

    type('Tipo de comprobante', '32');

    expect(optionsOf('Cliente')[0]).toBe('Consumidor final');
    type('Descripción', 'Camisa');
    type('Precio unitario (sin ITBIS)', '100');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).not.toHaveProperty('customerId');
  });

  it('asks a payment abroad for the income tax withheld, and a customer only if any', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': { status: 201, body: { document: { ...DOCUMENT, type: '47' } } },
    });
    renderAsTenantPage(<InvoiceForm />);

    type('Tipo de comprobante', '47');

    expect(optionsOf('Cliente')[0]).toBe('Sin cliente');
    expect(
      screen.getByText('Opcional. Si lo indica, debe tener identificación extranjera.'),
    ).toBeDefined();
    expect(optionsOf('Bien o servicio')).toEqual(['Servicio']);
    expect(screen.queryByLabelText('ITBIS retenido')).toBeNull();
    type('Descripción', 'Licencia de software');
    type('Precio unitario (sin ITBIS)', '10000');
    submit();
    expect(await screen.findByText('Indique lo retenido en esta línea.')).toBeDefined();

    type('ISR retenido', '2700');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toEqual({
      type: '47',
      payment: { type: 'cash' },
      adjustments: [],
      lines: [
        {
          name: 'Licencia de software',
          kind: 'service',
          quantity: '1',
          unitPrice: '10000',
          tax: 'exempt',
          withholding: { isr: '2700' },
        },
      ],
    });
  });

  it('asks a purchase for what each line withholds', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      'POST /api/invoices': { status: 201, body: { document: { ...DOCUMENT, type: '41' } } },
    });
    renderAsTenantPage(<InvoiceForm />);

    type('Tipo de comprobante', '41');
    await screen.findByRole('option', { name: /Hotel Ejemplo/ });
    expect(screen.queryByLabelText('Tipo de ingreso')).toBeNull();
    type('Cliente', HOTEL.id);
    type('Descripción', 'Servicio de jardinería');
    type('Precio unitario (sin ITBIS)', '5000');
    type('ITBIS retenido', '900');
    type('ISR retenido', '500');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toMatchObject({
      type: '41',
      customerId: HOTEL.id,
      lines: [{ withholding: { itbis: '900', isr: '500' } }],
    });
  });

  it('keeps each line within what a newly chosen type admits', () => {
    stubApi({ [ACTIVE_CUSTOMERS]: customerList([HOTEL]) });
    renderAsTenantPage(<InvoiceForm />);

    type('Forma de pago', 'credit');
    type('Tipo de comprobante', '46');

    expect(optionsOf('Impuesto')).toEqual(['ITBIS 0%']);
    expect((screen.getByLabelText('Impuesto') as HTMLSelectElement).value).toBe('itbis0');
    type('Tipo de comprobante', '43');
    expect((screen.getByLabelText('Forma de pago') as HTMLSelectElement).value).toBe('cash');
  });

  it.each([
    ['31', 'El cliente debe tener RNC o cédula.'],
    ['44', 'El cliente debe tener RNC, cédula o identificación extranjera.'],
    [
      '32',
      'Opcional. Desde DOP 250,000.00, el cliente es obligatorio y debe tener RNC, cédula o identificación extranjera.',
    ],
  ])('says what the customer of a type %s must have', (invoiceType, hint) => {
    stubApi({ [ACTIVE_CUSTOMERS]: customerList([HOTEL]) });
    renderAsTenantPage(<InvoiceForm />);

    type('Tipo de comprobante', invoiceType);

    expect(screen.getByText(hint)).toBeDefined();
  });

  it('searches the active customers, keeping the one chosen', async () => {
    const fetchMock = stubApi({
      [ACTIVE_CUSTOMERS]: customerList([HOTEL]),
      [`${ACTIVE_CUSTOMERS}&q=Zeta`]: customerList([ZETA]),
    });
    renderAsTenantPage(<InvoiceForm />);

    await screen.findByRole('option', { name: /Hotel Ejemplo/ });
    type('Cliente', HOTEL.id);
    type('Buscar cliente', 'Zeta');

    expect(await screen.findByRole('option', { name: 'Zeta, S.R.L.' })).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`GET ${ACTIVE_CUSTOMERS}&q=Zeta`);
    expect((screen.getByLabelText('Cliente') as HTMLSelectElement).value).toBe(HOTEL.id);
  });

  it('suggests adding a customer when there is none', async () => {
    stubApi({ [ACTIVE_CUSTOMERS]: customerList([]) });
    renderAsTenantPage(<InvoiceForm />);

    expect(await screen.findByText(/Todavía no hay clientes\./)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Registrar un cliente' }).getAttribute('href')).toBe(
      '/clientes/nuevo',
    );
  });
});

describe('DocumentsList', () => {
  it('lists documents with their total and status, linking to each', async () => {
    stubApi({ '/api/documents?page=1': listOf([DOCUMENT]) });
    renderAsTenantPage(<DocumentsList />);

    const link = await screen.findByRole('link', { name: 'E310000000001' });
    expect(link.getAttribute('href')).toBe(`/comprobantes/${DOCUMENT.id}`);
    const row = link.closest('tr')!;
    expect(within(row).getByText('2,950.00')).toBeDefined();
    expect(within(row).getByText('En proceso')).toBeDefined();
    expect(within(row).getByText('Factura de crédito fiscal')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Siguiente' })).toBeNull();
  });

  it('shows a document’s verdict as DGII sends it, without asking again until then', async () => {
    let answers = 0;
    const fetchMock = stubApi({
      '/api/documents?page=1': () =>
        listOf([answers++ === 0 ? DOCUMENT : { ...DOCUMENT, status: 'accepted' }]),
    });
    renderAsTenantPage(<DocumentsList />);
    const link = await screen.findByRole('link', { name: 'E310000000001' });
    expect(within(link.closest('tr')!).getByText('En proceso')).toBeDefined();

    const [stream] = FakeEventSource.instances;
    expect(stream!.url).toBe('/api/documents/events');
    expect(listReads(fetchMock)).toBe(1);
    act(() => stream!.emit({ documentId: DOCUMENT.id, status: 'accepted' }));

    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText('Aceptado')).toBeDefined(),
    );
    expect(within(screen.getByRole('table')).queryByText('En proceso')).toBeNull();
  });

  it('reads the list again after the stream reconnects, for what it missed, and stops on leaving', async () => {
    const fetchMock = stubApi({ '/api/documents?page=1': listOf([DOCUMENT]) });
    const { unmount } = renderAsTenantPage(<DocumentsList />);
    await screen.findByRole('link', { name: 'E310000000001' });
    const [stream] = FakeEventSource.instances;

    act(() => stream!.open());
    expect(listReads(fetchMock)).toBe(1);
    act(() => stream!.open());
    await waitFor(() => expect(listReads(fetchMock)).toBe(2));

    unmount();
    expect(stream!.closed).toBe(true);
  });

  it('says which document a note modifies', async () => {
    stubApi({
      '/api/documents?page=1': listOf([
        { ...DOCUMENT, type: '34', encf: 'E340000000001', referencedNcf: 'E310000000001' },
      ]),
    });
    renderAsTenantPage(<DocumentsList />);

    const row = (await screen.findByRole('link', { name: 'E340000000001' })).closest('tr')!;
    expect(within(row).getByText('Modifica E310000000001')).toBeDefined();
  });

  it('pages through many documents', async () => {
    const fetchMock = stubApi({
      '/api/documents?page=1': listOf([DOCUMENT], 30),
      '/api/documents?page=2': {
        status: 200,
        body: {
          documents: [{ ...DOCUMENT, encf: 'E310000000002' }],
          page: 2,
          pageSize: 25,
          total: 30,
        },
      },
    });
    renderAsTenantPage(<DocumentsList />);

    fireEvent.click(await screen.findByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByRole('link', { name: 'E310000000002' })).toBeDefined();
    expect(screen.getByText('Página 2 de 2')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain('GET /api/documents?page=2');
  });

  it('offers a new document only to those who may issue, and the export to every viewer', async () => {
    stubApi({ '/api/documents?page=1': listOf([]) });
    renderAsTenantPage(<DocumentsList />, ['billing.invoices.view']);

    expect(await screen.findByText('Todavía no hay comprobantes.')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Nuevo comprobante' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Exportar CSV' }).getAttribute('href')).toBe(
      '/api/documents/export',
    );
  });

  it.each([
    ['type', () => type('Tipo', '34'), 'type=34'],
    ['status', () => type('Estado', 'accepted'), 'status=accepted'],
    ['first day', () => type('Emitidos desde', '2026-10-01'), 'from=2026-10-01'],
    ['last day', () => type('Emitidos hasta', '2026-10-31'), 'to=2026-10-31'],
    ['customer', () => type('Cliente', HOTEL.id), `customerId=${HOTEL.id}`],
    [
      'e-NCF',
      () => {
        type('Buscar por e-NCF', ' E34 ');
        fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
      },
      'q=E34',
    ],
  ])('filters by %s, and exports exactly what it shows', async (_filter, apply, query) => {
    const fetchMock = stubApi({
      '/api/documents?page=1': listOf([DOCUMENT]),
      [`/api/documents?${query}&page=1`]: listOf([]),
      '/api/customers?page=1': customerList([HOTEL]),
    });
    renderAsTenantPage(<DocumentsList />);
    await screen.findByRole('link', { name: 'E310000000001' });
    await screen.findByRole('option', { name: /Hotel Ejemplo/ });

    apply();

    expect(await screen.findByText('Ningún comprobante coincide con los filtros.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`GET /api/documents?${query}&page=1`);
    expect(screen.getByRole('link', { name: 'Exportar CSV' }).getAttribute('href')).toBe(
      `/api/documents/export?${query}`,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Quitar filtros' }));
    expect(await screen.findByRole('link', { name: 'E310000000001' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Exportar CSV' }).getAttribute('href')).toBe(
      '/api/documents/export',
    );
  });

  it('names a range ending before it starts, instead of asking for it', async () => {
    const fetchMock = stubApi({ '/api/documents?page=1': listOf([DOCUMENT]) });
    renderAsTenantPage(<DocumentsList />);
    await screen.findByRole('link', { name: 'E310000000001' });

    type('Emitidos desde', '2026-10-31');
    type('Emitidos hasta', '2026-10-01');

    expect(
      await screen.findByText('La fecha final no puede ser anterior a la inicial.'),
    ).toBeDefined();
    expect(requestsMade(fetchMock).filter((request) => request.includes('to='))).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Exportar CSV' })).toBeNull();
  });
});

describe('DocumentDetail', () => {
  it('shows where it stands, and its printed representation and XML', async () => {
    stubApi({ [DOCUMENT_PATH]: { status: 200, body: { document: DOCUMENT } } });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    expect(await screen.findByRole('heading', { name: 'E310000000001' })).toBeDefined();
    expect(
      within(screen.getByText('Total').parentElement!).getByText('DOP 2,950.00'),
    ).toBeDefined();
    expect(screen.getByText('Ab3x9Q')).toBeDefined();
    expect(screen.getByText('TrackId: track-1')).toBeDefined();
    const pdf = screen.getByRole('link', { name: 'Ver representación impresa (PDF)' });
    expect(pdf.getAttribute('href')).toBe(`${DOCUMENT_PATH}/pdf`);
    expect(pdf.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('link', { name: 'Descargar XML' }).getAttribute('href')).toBe(
      `${DOCUMENT_PATH}/xml`,
    );
    expect(screen.getByRole('status').textContent).toContain('La DGII lo está validando');
  });

  it('shows the total in the other currency the document states, with its rate', async () => {
    const otherCurrency = {
      code: 'USD',
      rate: '58.5000',
      totals: { total: '50.43' },
      lines: [],
      adjustments: [],
    };
    stubApi({
      [DOCUMENT_PATH]: { status: 200, body: { document: { ...DOCUMENT, otherCurrency } } },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    expect(await screen.findByText('USD 50.43 a la tasa de 58.5000')).toBeDefined();
  });

  it('says how much of the total is the legal tip, when it has one', async () => {
    const dinner = {
      ...DOCUMENT,
      total: '1280.00',
      totals: { taxed: '1000.00', itbis: '180.00', legalTip: '100.00', total: '1280.00' },
    };
    stubApi({ [DOCUMENT_PATH]: { status: 200, body: { document: dinner } } });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    expect(await screen.findByText('Incluye propina legal de DOP 100.00')).toBeDefined();
  });

  it('does not mention a legal tip a document does not have', async () => {
    stubApi({ [DOCUMENT_PATH]: { status: 200, body: { document: DOCUMENT } } });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    await screen.findByRole('heading', { name: 'E310000000001' });
    expect(screen.queryByText(/propina legal/)).toBeNull();
  });

  it('shows the verdict on the page when DGII sends it', async () => {
    let answers = 0;
    stubApi({
      [DOCUMENT_PATH]: () => ({
        status: 200,
        body: { document: answers++ === 0 ? DOCUMENT : { ...DOCUMENT, status: 'accepted' } },
      }),
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);
    expect(await screen.findByRole('status')).toBeDefined();

    act(() => FakeEventSource.instances[0]!.emit({ documentId: DOCUMENT.id, status: 'accepted' }));

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByText('Aceptado')).toBeDefined();
  });

  it('offers notes on a document that reached DGII, saying what is left to credit', async () => {
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: { document: { ...DOCUMENT, status: 'accepted', creditable: '1770.00' } },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    const credit = await screen.findByRole('link', { name: 'Emitir nota de crédito' });
    expect(credit.getAttribute('href')).toBe(`/comprobantes/${DOCUMENT.id}/nota?tipo=34`);
    expect(screen.getByRole('link', { name: 'Emitir nota de débito' }).getAttribute('href')).toBe(
      `/comprobantes/${DOCUMENT.id}/nota?tipo=33`,
    );
    const creditable = screen.getByText('Disponible para notas de crédito').parentElement!;
    expect(within(creditable).getByText('DOP 1,770.00')).toBeDefined();
  });

  it.each([
    ['an unsent document', 'signed' as const, undefined],
    ['a rejected document', 'rejected' as const, undefined],
    ['a viewer', 'accepted' as const, ['billing.invoices.view' as const]],
  ])('offers no notes to %s', async (_case, status, permissions) => {
    stubApi({ [DOCUMENT_PATH]: { status: 200, body: { document: { ...DOCUMENT, status } } } });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />, permissions);

    await screen.findByRole('heading', { name: 'E310000000001' });
    expect(screen.queryByRole('link', { name: 'Emitir nota de crédito' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Emitir nota de débito' })).toBeNull();
  });

  it('lists the notes issued on it', async () => {
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: {
          document: {
            ...DOCUMENT,
            status: 'accepted',
            notes: [
              {
                id: 'n1',
                type: '34',
                encf: 'E340000000001',
                issuedOn: '2026-10-23',
                total: '1180.00',
                status: 'accepted',
              },
            ],
          },
        },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    const section = within(
      (await screen.findByRole('heading', { name: 'Notas sobre este comprobante' })).closest(
        'section',
      )!,
    );
    expect(section.getByRole('link', { name: 'E340000000001' }).getAttribute('href')).toBe(
      '/comprobantes/n1',
    );
    expect(section.getByText('Nota de crédito')).toBeDefined();
    expect(section.getByText('DOP 1,180.00')).toBeDefined();
    expect(section.getByText('Aceptado')).toBeDefined();
  });

  it('links a note to the document it modifies, or names it when issued elsewhere', async () => {
    const note = { ...DOCUMENT, type: '34' as const, encf: 'E340000000001' };
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: {
          document: { ...note, referencedNcf: 'E310000000001', referencedDocumentId: 'd1' },
        },
      },
      '/api/documents/other': {
        status: 200,
        body: { document: { ...note, id: 'other', referencedNcf: 'B0100000001' } },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    const link = await screen.findByRole('link', { name: 'E310000000001' });
    expect(link.getAttribute('href')).toBe('/comprobantes/d1');
    expect(link.parentElement!.textContent).toBe('Modifica el comprobante E310000000001');

    renderAsTenantPage(<DocumentDetail id="other" />);
    expect(await screen.findByText('B0100000001')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'B0100000001' })).toBeNull();
  });

  it("shows its buyer's commercial approval, or rejection and reason", async () => {
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: {
          document: {
            ...DOCUMENT,
            status: 'accepted',
            buyerApproval: {
              decision: 'rejected',
              reason: 'Factura duplicada',
              decidedAt: '23-10-2026 09:00:00',
              receivedAt: '2026-10-23T13:00:01.000Z',
            },
          },
        },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    const section = within(
      (await screen.findByRole('heading', { name: 'Aprobación comercial del comprador' })).closest(
        'section',
      )!,
    );
    expect(section.getByText(/El comprador rechazó este comprobante/)).toBeDefined();
    expect(section.getByText('Motivo: Factura duplicada')).toBeDefined();
    expect(section.getByText('Decidido el 23-10-2026 09:00:00')).toBeDefined();
  });

  it('shows no commercial approval before the buyer sends one', async () => {
    stubApi({ [DOCUMENT_PATH]: { status: 200, body: { document: DOCUMENT } } });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    await screen.findByRole('heading', { name: 'E310000000001' });
    expect(screen.queryByText('Aprobación comercial del comprador')).toBeNull();
  });

  it('sends a signed, unsent document to DGII', async () => {
    const fetchMock = stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: { document: { ...DOCUMENT, status: 'signed', submissions: [] } },
      },
      [`POST ${DOCUMENT_PATH}/submit`]: { status: 200, body: { document: DOCUMENT } },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    expect(await screen.findByText(/todavía no se ha enviado a la DGII/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a la DGII' }));

    expect(await screen.findByText('TrackId: track-1')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Enviar a la DGII' })).toBeNull();
    expect(requestsMade(fetchMock)).toContain(`POST ${DOCUMENT_PATH}/submit`);
  });

  it('says why DGII could not take it, when sending fails again', async () => {
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: { document: { ...DOCUMENT, status: 'signed', submissions: [] } },
      },
      [`POST ${DOCUMENT_PATH}/submit`]: {
        status: 502,
        body: { error: { code: 'DGII_ERROR', message: 'No se pudo conectar con la DGII.' } },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enviar a la DGII' }));

    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo conectar con la DGII.');
  });

  it('does not offer sending to a viewer', async () => {
    stubApi({
      [DOCUMENT_PATH]: {
        status: 200,
        body: { document: { ...DOCUMENT, status: 'signed', submissions: [] } },
      },
    });
    renderAsTenantPage(<DocumentDetail id={DOCUMENT.id} />, ['billing.invoices.view']);

    expect(await screen.findByText(/todavía no se ha enviado a la DGII/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Enviar a la DGII' })).toBeNull();
  });
});

describe('SequencesView', () => {
  it('lists the ranges with what each has left, and records a new one', async () => {
    let sequences = [
      {
        id: 's1',
        documentType: '32',
        rangeStart: 1,
        rangeEnd: 1000,
        next: 11,
        remaining: 990,
        usable: true,
      },
    ];
    const recorded = {
      id: 's2',
      documentType: '31',
      rangeStart: 1,
      rangeEnd: 500,
      next: 1,
      expiresOn: '2027-12-31',
      remaining: 500,
      usable: true,
    };
    const fetchMock = stubApi({
      '/api/sequences': () => ({ status: 200, body: { sequences } }),
      'POST /api/sequences': () => {
        sequences = [recorded, ...sequences];
        return { status: 201, body: { sequence: recorded } };
      },
    });
    renderAsTenantPage(<SequencesView />);

    const table = await screen.findByRole('table');
    const row = within(table).getByText('E32 · Factura de consumo').closest('tr')!;
    expect(within(row).getByText('990')).toBeDefined();
    expect(within(row).getByText('No vence')).toBeDefined();
    type('Desde', '1');
    type('Hasta', '500');
    type('Vence', '2027-12-31');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar rango' }));

    expect((await screen.findByRole('status')).textContent).toBe('Rango registrado.');
    expect(
      await within(screen.getByRole('table')).findByText('E31 · Factura de crédito fiscal'),
    ).toBeDefined();
    const index = requestsMade(fetchMock).indexOf('POST /api/sequences');
    // What the API's own schema made of the typed values (numbers), not the raw strings.
    expect(sentBody(fetchMock, index)).toEqual({
      documentType: '31',
      rangeStart: 1,
      rangeEnd: 500,
      expiresOn: '2027-12-31',
    });
  });

  it('checks the range itself, and calls the API with nothing, when it is empty or inverted', async () => {
    const fetchMock = stubApi({
      '/api/sequences': { status: 200, body: { sequences: [] } },
      'POST /api/sequences': { status: 201, body: {} },
    });
    renderAsTenantPage(<SequencesView />);
    await screen.findByText(/no tiene rangos|Registrar rango/i);

    fireEvent.click(screen.getByRole('button', { name: 'Registrar rango' }));
    expect(
      (await screen.findAllByText(/./, { selector: 'p.text-destructive' })).length,
    ).toBeGreaterThan(0);

    type('Desde', '500');
    type('Hasta', '100');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar rango' }));
    expect(
      await screen.findByText('El final del rango no puede ser menor que su inicio.'),
    ).toBeDefined();

    expect(requestsMade(fetchMock)).not.toContain('POST /api/sequences');
  });
});
