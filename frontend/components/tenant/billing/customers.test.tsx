/** @vitest-environment jsdom */
import type { Customer } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, type StubResponse } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { CustomerDetail, CustomerForm, CustomersList } from './customers';

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

beforeEach(() => {
  router.push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const HOTEL: Customer = {
  id: '0123456789abcdef01234567',
  name: 'Hotel Ejemplo, S.A.',
  rnc: '101000002',
  isActive: true,
};
const ACME: Customer = {
  id: '0123456789abcdef01234568',
  name: 'Acme Inc.',
  foreignId: 'P1234567',
  isActive: false,
};
const HOTEL_PATH = `/api/customers/${HOTEL.id}`;

const customerList = (customers: Customer[]): StubResponse => ({
  status: 200,
  body: { customers, page: 1, pageSize: 25, total: customers.length },
});

describe('CustomersList', () => {
  it('lists the active customers, linking to each', async () => {
    stubApi({ '/api/customers?page=1&status=active': customerList([HOTEL]) });
    renderAsTenantPage(<CustomersList />);

    const link = await screen.findByRole('link', { name: HOTEL.name });
    expect(link.getAttribute('href')).toBe(`/clientes/${HOTEL.id}`);
    expect(within(link.closest('tr')!).getByText('101000002')).toBeDefined();
  });

  it('shows the inactive ones or all on request, and searches them', async () => {
    const fetchMock = stubApi({
      '/api/customers?page=1&status=active': customerList([HOTEL]),
      '/api/customers?page=1': customerList([ACME, HOTEL]),
      '/api/customers?page=1&q=P123': customerList([ACME]),
    });
    renderAsTenantPage(<CustomersList />);
    await screen.findByRole('link', { name: HOTEL.name });

    type('Mostrar', 'all');
    const acme = (await screen.findByRole('link', { name: ACME.name })).closest('tr')!;
    expect(within(acme).getByText('Inactivo')).toBeDefined();
    expect(within(acme).getByText('P1234567')).toBeDefined();

    type('Buscar por nombre, RNC, identificación o correo', ' P123 ');
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));

    await vi.waitFor(() => expect(screen.queryByRole('link', { name: HOTEL.name })).toBeNull());
    expect(requestsMade(fetchMock)).toContain('GET /api/customers?page=1&q=P123');
  });

  it('says when nothing matches', async () => {
    stubApi({
      '/api/customers?page=1&status=active': customerList([HOTEL]),
      '/api/customers?page=1&status=inactive': customerList([]),
    });
    renderAsTenantPage(<CustomersList />);
    await screen.findByRole('link', { name: HOTEL.name });

    type('Mostrar', 'inactive');

    expect(await screen.findByText('Ningún cliente coincide con la búsqueda.')).toBeDefined();
  });
});

describe('CustomerForm', () => {
  it('creates a customer with an RNC, then returns to the list', async () => {
    const fetchMock = stubApi({
      'POST /api/customers': { status: 201, body: { customer: HOTEL } },
    });
    renderAsTenantPage(<CustomerForm />);

    type('Nombre o razón social', HOTEL.name);
    type('Identificación', 'rnc');
    type('RNC o cédula', HOTEL.rnc!);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/clientes'));
    expect(sentBody(fetchMock)).toEqual({ name: HOTEL.name, rnc: HOTEL.rnc });
  });

  it('creates a foreign customer, identified instead of an RNC', async () => {
    const fetchMock = stubApi({
      'POST /api/customers': { status: 201, body: { customer: ACME } },
    });
    renderAsTenantPage(<CustomerForm />);

    type('Nombre o razón social', ACME.name);
    type('Identificación', 'rnc');
    type('RNC o cédula', '101000002');
    type('Identificación', 'foreignId');
    expect(screen.queryByLabelText('RNC o cédula')).toBeNull();
    type('Identificación extranjera', 'P1234567');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    // The RNC typed before choosing a foreign ID is not sent.
    expect(sentBody(fetchMock)).toEqual({ name: ACME.name, foreignId: 'P1234567' });
  });

  it('names what DGII would refuse before sending anything', async () => {
    const fetchMock = stubApi({});
    renderAsTenantPage(<CustomerForm />);

    type('Identificación', 'rnc');
    type('RNC o cédula', '1234');
    type('Correo', 'ana@localhost');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Ingrese el nombre o la razón social.')).toBeDefined();
    expect(screen.getByText('El RNC debe tener 9 dígitos (u 11 si es una cédula).')).toBeDefined();
    expect(screen.getByText('Ingrese un correo válido.')).toBeDefined();
    expect(requestsMade(fetchMock)).toEqual([]);
  });

  it('shows the API’s refusal on its field', async () => {
    const duplicate = 'Ya existe un cliente con ese RNC (búsquelo también entre los inactivos).';
    stubApi({
      'POST /api/customers': {
        status: 409,
        body: { error: { code: 'CONFLICT', message: duplicate, fields: { rnc: duplicate } } },
      },
    });
    renderAsTenantPage(<CustomerForm />);

    type('Nombre o razón social', 'Otro');
    type('Identificación', 'rnc');
    type('RNC o cédula', HOTEL.rnc!);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect((await screen.findByRole('alert')).textContent).toBe(duplicate);
    expect(screen.getByLabelText('RNC o cédula').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('CustomerDetail', () => {
  it('corrects a customer in place', async () => {
    const fetchMock = stubApi({
      [HOTEL_PATH]: { status: 200, body: { customer: HOTEL } },
      [`PUT ${HOTEL_PATH}`]: {
        status: 200,
        body: { customer: { ...HOTEL, email: 'cuentas@hotel.example' } },
      },
    });
    renderAsTenantPage(<CustomerDetail id={HOTEL.id} />);

    await screen.findByRole('heading', { name: HOTEL.name });
    expect((screen.getByLabelText('RNC o cédula') as HTMLInputElement).value).toBe(HOTEL.rnc);
    type('Correo', 'cuentas@hotel.example');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect((await screen.findByRole('status')).textContent).toBe('Cliente guardado.');
    const index = requestsMade(fetchMock).indexOf(`PUT ${HOTEL_PATH}`);
    expect(sentBody(fetchMock, index)).toEqual({
      name: HOTEL.name,
      rnc: HOTEL.rnc,
      email: 'cuentas@hotel.example',
    });
    expect(router.push).not.toHaveBeenCalled();
  });

  it('deactivates a customer, then reactivates it', async () => {
    let customer = HOTEL;
    const fetchMock = stubApi({
      [HOTEL_PATH]: () => ({ status: 200, body: { customer } }),
      [`PATCH ${HOTEL_PATH}`]: () => {
        customer = { ...customer, isActive: !customer.isActive };
        return { status: 200, body: { customer } };
      },
    });
    renderAsTenantPage(<CustomerDetail id={HOTEL.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Desactivar cliente' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Reactivar cliente' }));
    expect(screen.getByText('Inactivo')).toBeDefined();
    expect(await screen.findByRole('button', { name: 'Desactivar cliente' })).toBeDefined();
    const patches = requestsMade(fetchMock)
      .map((request, index) => [request, index] as const)
      .filter(([request]) => request === `PATCH ${HOTEL_PATH}`)
      .map(([, index]) => sentBody(fetchMock, index));
    expect(patches).toEqual([{ isActive: false }, { isActive: true }]);
  });
});
