/** @vitest-environment jsdom */
import type { PlatformOrganization, Subscription } from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, UNAUTHENTICATED } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { PLANS } from './billing/fixtures';
import { CreateOrganizationForm } from './create-organization-form';
import { OrganizationDetail } from './organization-detail';
import { OrganizationsList } from './organizations-list';
import { PlatformShell } from './platform-shell';

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/organizaciones',
}));

const ORGANIZATION: PlatformOrganization = {
  id: '0123456789abcdef01234567',
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000001',
  plan: 'essential',
  billingInterval: 'monthly',
  ambiente: 'testecf',
  onboardingStatus: 'pending',
  isActive: true,
  createdAt: '2026-10-06T12:00:00.000Z',
};
const ORGANIZATION_PATH = `/api/platform/organizations/${ORGANIZATION.id}`;
const SUBSCRIPTION: Subscription = {
  plan: 'essential',
  billingInterval: 'monthly',
  status: 'active',
  billedBy: 'billingsoft',
  prepaid: false,
  term: null,
  termsAccepted: true,
  priceChange: null,
  charge: { price: 475, discountAmount: 0, total: 475 },
  recommendation: null,
  period: { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:00:00.000Z' },
  nextChargeOn: null,
  users: { used: 1, limit: 1 },
  transactions: {
    used: 120,
    included: 300,
    extra: 0,
    overageUnitPrice: 4.75,
    overageAmount: 0,
    packs: 0,
  },
};
/** What the detail page also reads: the Organization's plan and usage. */
const SUBSCRIPTION_ROUTE = {
  [`${ORGANIZATION_PATH}/subscription`]: { status: 200, body: { subscription: SUBSCRIPTION } },
};

beforeEach(() => {
  router.replace.mockReset();
  window.history.pushState({}, '', '/organizaciones');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('PlatformShell', () => {
  it('shows the console to an operator, with their name in the account menu', async () => {
    stubApi({
      '/api/platform/me': {
        status: 200,
        body: {
          operator: {
            id: 'p1',
            email: 'ops@billingsoft.net',
            name: 'Operadora',
            totpEnabled: false,
          },
        },
      },
    });
    renderWithProviders(
      <PlatformShell>
        <p>consola</p>
      </PlatformShell>,
    );

    expect(await screen.findByText('consola')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Organizaciones' }).getAttribute('aria-current')).toBe(
      'page',
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Menú de la cuenta' }), { key: 'Enter' });
    expect(await screen.findByText('ops@billingsoft.net')).toBeDefined();
  });

  it('sends anyone without an operator session to the console login, and back', async () => {
    stubApi({ '/api/platform/me': UNAUTHENTICATED });
    renderWithProviders(
      <PlatformShell>
        <p>consola</p>
      </PlatformShell>,
    );

    await vi.waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/login?next=%2Forganizaciones'),
    );
    expect(screen.queryByText('consola')).toBeNull();
  });
});

describe('OrganizationsList', () => {
  const show = (organizations: unknown[]) => {
    stubApi({ '/api/platform/organizations': { status: 200, body: { organizations } } });
    renderWithProviders(<OrganizationsList />);
  };

  it('lists Organizations with their status, linking to each', async () => {
    show([ORGANIZATION]);

    const link = await screen.findByRole('link', { name: 'Hotel Ejemplo SRL' });
    expect(link.getAttribute('href')).toBe(`/organizaciones/${ORGANIZATION.id}`);
    const row = link.closest('tr')!;
    expect(within(row).getByText('131000001')).toBeDefined();
    expect(within(row).getByText('Pendiente')).toBeDefined();
    expect(within(row).getByText('Activa')).toBeDefined();
  });

  it('hides the inactive Organizations until asked for, and says how many are hidden', async () => {
    show([ORGANIZATION, { ...ORGANIZATION, id: 'x', razonSocial: 'Otra', isActive: false }]);

    await screen.findByRole('link', { name: 'Hotel Ejemplo SRL' });
    expect(screen.queryByRole('link', { name: 'Otra' })).toBeNull();
    expect(screen.getByText('1 de 2 organizaciones')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Hay 1 inactiva oculta/ }));

    expect(
      within(screen.getByRole('link', { name: 'Otra' }).closest('tr')!).getByText('Inactiva'),
    ).toBeDefined();
    expect(screen.getByRole('link', { name: 'Hotel Ejemplo SRL' })).toBeDefined();
  });

  it('shows only the inactive ones when asked', async () => {
    show([ORGANIZATION, { ...ORGANIZATION, id: 'x', razonSocial: 'Otra', isActive: false }]);
    await screen.findByRole('link', { name: 'Hotel Ejemplo SRL' });

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'inactive' } });

    expect(screen.getByRole('link', { name: 'Otra' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Hotel Ejemplo SRL' })).toBeNull();
  });

  it('filters by what it is called, its plan and its environment, and clears them', async () => {
    show([
      ORGANIZATION,
      {
        ...ORGANIZATION,
        id: 'b',
        razonSocial: 'Ferretería Díaz',
        rnc: '101000002',
        plan: 'max',
        ambiente: 'ecf',
      },
      {
        ...ORGANIZATION,
        id: 'c',
        razonSocial: 'Colmado Sol',
        rnc: '101000003',
        plan: 'max',
        ambiente: 'testecf',
      },
    ]);
    await screen.findByRole('link', { name: 'Colmado Sol' });

    fireEvent.change(screen.getByLabelText('Buscar por nombre, RNC o correo'), {
      target: { value: 'ferreteria' },
    });
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Colmado Sol' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Ferretería Díaz' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Quitar filtros' }));
    expect(await screen.findByRole('link', { name: 'Colmado Sol' })).toBeDefined();

    fireEvent.change(screen.getByLabelText('Plan'), { target: { value: 'max' } });
    fireEvent.change(screen.getByLabelText('Ambiente DGII'), { target: { value: 'ecf' } });
    expect(screen.getByRole('link', { name: 'Ferretería Díaz' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Colmado Sol' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Hotel Ejemplo SRL' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Buscar por nombre, RNC o correo'), {
      target: { value: 'nadie' },
    });
    expect(
      await screen.findByText('Ninguna organización coincide con esos filtros.'),
    ).toBeDefined();
  });

  it('says so when there are none', async () => {
    show([]);

    expect(await screen.findByText('Todavía no hay organizaciones.')).toBeDefined();
  });
});

describe('CreateOrganizationForm', () => {
  function fill() {
    type('Razón social', 'Hotel Ejemplo SRL');
    type('RNC', '131000001');
    type('Plan', 'pro');
    type('Periodo de pago', 'annual');
    type('Dirección', 'Calle El Conde 1, Santo Domingo');
    fireEvent.change(screen.getByLabelText('Ambiente DGII'), { target: { value: 'certecf' } });
    type('Nombre', 'Ana Admin');
    type('Correo', 'ana@hotel.example');
    fireEvent.click(screen.getByRole('button', { name: 'Crear organización' }));
  }

  it('provisions the Organization and its admin in one call, and reports the invitation', async () => {
    const fetchMock = stubApi({
      'POST /api/platform/organizations': {
        status: 201,
        body: { organization: ORGANIZATION, admin: { email: 'ana@hotel.example', invited: true } },
      },
    });
    renderWithProviders(<CreateOrganizationForm />);

    fill();

    expect((await screen.findByRole('status')).textContent).toBe(
      'Se creó Hotel Ejemplo SRL. Enviamos a ana@hotel.example un enlace para elegir su contraseña.',
    );
    expect(sentBody(fetchMock)).toEqual({
      razonSocial: 'Hotel Ejemplo SRL',
      rnc: '131000001',
      plan: 'pro',
      billingInterval: 'annual',
      address: 'Calle El Conde 1, Santo Domingo',
      ambiente: 'certecf',
      admin: { name: 'Ana Admin', email: 'ana@hotel.example' },
    });
    expect(screen.getByRole('link', { name: 'Hotel Ejemplo SRL' }).getAttribute('href')).toBe(
      `/organizaciones/${ORGANIZATION.id}`,
    );
  });

  it("shows the API's field errors next to their fields, the admin's included", async () => {
    stubApi({
      'POST /api/platform/organizations': {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: 'Ya existe una organización con ese RNC.',
            fields: {
              rnc: 'Ya existe una organización con ese RNC.',
              'admin.email': 'Desactivado.',
            },
          },
        },
      },
    });
    renderWithProviders(<CreateOrganizationForm />);

    fill();

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByLabelText('RNC').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Correo').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('OrganizationDetail', () => {
  it('links to where the Organization’s DGII certification stands', async () => {
    stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    const link = await screen.findByRole('link', { name: /avance de la certificación/ });

    expect(link.getAttribute('href')).toBe(`/organizaciones/${ORGANIZATION.id}/certificacion`);
  });

  describe('locking', () => {
    const LOCK_PATH = '/api/platform/billing/organizations';
    const open = () =>
      stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
        [`POST ${LOCK_PATH}/${ORGANIZATION.id}/lock`]: { status: 200, body: {} },
        [`DELETE ${LOCK_PATH}/${ORGANIZATION.id}/lock`]: { status: 200, body: {} },
      });

    it('locks the Organization with what the operator found, which only they can read', async () => {
      const fetchMock = open();
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      expect(screen.getByText(/Esta organización puede emitir/)).toBeDefined();
      type('Motivo y lo acordado con el cliente', 'La transferencia no existe.');
      fireEvent.click(screen.getByRole('button', { name: 'Bloquear la cuenta' }));

      await waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`POST ${LOCK_PATH}/${ORGANIZATION.id}/lock`),
      );
      const index = requestsMade(fetchMock).indexOf(`POST ${LOCK_PATH}/${ORGANIZATION.id}/lock`);
      expect(sentBody(fetchMock, index)).toEqual({ note: 'La transferencia no existe.' });
    });

    it('lifts a lock an operator put, and shows who put it and why', async () => {
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: {
          status: 200,
          body: {
            organization: {
              ...ORGANIZATION,
              lock: {
                reason: 'operator',
                at: '2026-11-20T15:00:00.000Z',
                by: 'ops@billingsoft.net',
                note: 'Habló con el contador.',
              },
            },
          },
        },
        [`DELETE ${LOCK_PATH}/${ORGANIZATION.id}/lock`]: { status: 200, body: {} },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      expect(await screen.findByText(/Bloqueada por un operador el/)).toBeDefined();
      expect(screen.getByText('Por ops@billingsoft.net')).toBeDefined();
      expect(screen.getByText('Habló con el contador.')).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Bloquear la cuenta' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Desbloquear' }));

      await waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`DELETE ${LOCK_PATH}/${ORGANIZATION.id}/lock`),
      );
    });

    it('does not offer to lift the lock the billing job put: the payment lifts it', async () => {
      stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: {
          status: 200,
          body: {
            organization: {
              ...ORGANIZATION,
              lock: { reason: 'overdue', at: '2026-11-20T15:00:00.000Z' },
            },
          },
        },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      expect(
        await screen.findByText(/un cobro por transferencia venció sin confirmarse/),
      ).toBeDefined();
      expect(screen.getByText(/Se desbloquea sola al confirmar el pago/)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Desbloquear' })).toBeNull();
    });
  });

  it('offers a partner only monthly payment: it is charged for its customers too, who pay monthly', async () => {
    stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);
    await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
    const interval = () => screen.getByLabelText('Periodo de pago') as HTMLSelectElement;
    expect([...interval().options].map((option) => option.value)).toEqual(['monthly', 'annual']);

    type('Plan', 'partner');

    expect([...interval().options].map((option) => option.value)).toEqual(['monthly']);
  });

  it('saves only the fields that changed', async () => {
    const fetchMock = stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
      [`PATCH ${ORGANIZATION_PATH}`]: {
        status: 200,
        body: { organization: { ...ORGANIZATION, plan: 'pro' } },
      },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
    type('Plan', 'pro');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect((await screen.findByRole('status')).textContent).toBe('Cambios guardados.');
    const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
    expect(sentBody(fetchMock, index)).toEqual({ plan: 'pro' });
  });

  describe('the RNC', () => {
    const open = (patch: Record<string, unknown>) =>
      stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
        [`PATCH ${ORGANIZATION_PATH}`]: patch as never,
      });

    it('is changed on its own, saying what the change resets', async () => {
      const fetchMock = open({
        status: 200,
        body: { organization: { ...ORGANIZATION, rnc: '131000002' } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      expect(
        screen.getByText(/Solo puede cambiarse mientras la organización no haya estado/),
      ).toBeTruthy();
      type('RNC', '131000002');
      type('Ambiente DGII', 'ecf');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

      expect((await screen.findByRole('status')).textContent).toBe('Cambios guardados.');
      const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
      expect(sentBody(fetchMock, index)).toEqual({ rnc: '131000002' });
    });

    it('shows the API’s refusal next to the field', async () => {
      open({
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: 'No se puede cambiar el RNC: la organización ya ha estado en producción.',
            fields: {
              rnc: 'No se puede cambiar el RNC: la organización ya ha estado en producción.',
            },
          },
        },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      type('RNC', '131000002');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

      await waitFor(() =>
        expect(screen.getByLabelText('RNC').getAttribute('aria-invalid')).toBe('true'),
      );
    });
  });

  it('adds the address an Organization provisioned before it was asked for lacks', async () => {
    const fetchMock = stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
      [`PATCH ${ORGANIZATION_PATH}`]: {
        status: 200,
        body: { organization: { ...ORGANIZATION, address: 'Calle El Conde 1' } },
      },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
    type('Dirección', 'Calle El Conde 1');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await screen.findByRole('status');
    const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
    expect(sentBody(fetchMock, index)).toEqual({ address: 'Calle El Conde 1' });
  });

  it('deactivates instead of deleting, and can reactivate', async () => {
    let organization = ORGANIZATION;
    const fetchMock = stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: () => ({ status: 200, body: { organization } }),
      [`PATCH ${ORGANIZATION_PATH}`]: () => {
        organization = { ...organization, isActive: !organization.isActive };
        return { status: 200, body: { organization } };
      },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Desactivar organización' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reactivar organización' }));
    await screen.findByRole('button', { name: 'Desactivar organización' });

    const patches = requestsMade(fetchMock)
      .map((request, index) => [request, index] as const)
      .filter(([request]) => request.startsWith('PATCH'))
      .map(([, index]) => sentBody(fetchMock, index));
    expect(patches).toEqual([{ isActive: false }, { isActive: true }]);
    expect(requestsMade(fetchMock).some((request) => request.startsWith('DELETE'))).toBe(false);
  });

  describe('partnership', () => {
    const show = (organization: PlatformOrganization) => {
      stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);
    };

    it('is the Partner plan: chosen in the plan field, like any other', async () => {
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
        [`PATCH ${ORGANIZATION_PATH}`]: {
          status: 200,
          body: { organization: { ...ORGANIZATION, plan: 'partner' } },
        },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      type('Plan', 'partner');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

      await screen.findByRole('status');
      const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
      expect(sentBody(fetchMock, index)).toEqual({ plan: 'partner' });
      // There is no longer a separate switch for it.
      expect(screen.queryByRole('button', { name: /socio/i })).toBeNull();
    });

    it('tells an Organization on another plan how to become a partner', async () => {
      show(ORGANIZATION);

      expect(await screen.findByText(/Elija el plan Socio/)).toBeDefined();
    });

    it('says what a partner pays: the platform fee, and its customers’ plans below retail', async () => {
      show({ ...ORGANIZATION, plan: 'partner' });

      expect(await screen.findByText(/Esta organización es un socio/)).toBeDefined();
      expect(screen.getByText(/RD\$1,500 al mes/)).toBeDefined();
      expect(screen.getByText(/30% menos que el precio al público/)).toBeDefined();
    });

    it('shows the operator what a partner owes, and asks for it only for a partner', async () => {
      const statement = {
        currency: 'DOP',
        period: SUBSCRIPTION.period,
        nextChargeOn: null,
        platform: {
          plan: 'partner',
          charge: { price: 1500, discountAmount: 0, total: 1500 },
          transactions: { used: 0, included: 3000, extra: 0 },
          overageAmount: 0,
        },
        customers: [],
        totals: { monthly: 1500 },
      };
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: {
          status: 200,
          body: { organization: { ...ORGANIZATION, plan: 'partner' } },
        },
        [`${ORGANIZATION_PATH}/statement`]: { status: 200, body: { statement } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      expect(await screen.findByRole('heading', { name: 'Estado de cuenta' })).toBeDefined();
      expect(await screen.findByText(/Aún no hay clientes/)).toBeDefined();
      expect(requestsMade(fetchMock)).toContain(`GET ${ORGANIZATION_PATH}/statement`);
    });

    it('does not ask for a statement for an Organization that is not a partner', async () => {
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      expect(requestsMade(fetchMock).some((request) => request.endsWith('/statement'))).toBe(false);
    });

    it('has nothing to say to a partner’s own customer, which cannot be one', async () => {
      show({ ...ORGANIZATION, partnerId: '0123456789abcdef00000001', externalRef: 't1' });

      await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
      expect(screen.queryByRole('heading', { name: 'Socio' })).toBeNull();
    });
  });

  it('shows the plan and what it has used this month', async () => {
    stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    expect(await screen.findByText('120 de 300')).toBeDefined();
    expect(screen.getByText('1 de 1')).toBeDefined();
    expect(screen.getByText('Plan Esencial · pago mensual')).toBeDefined();
  });

  it('changes the plan and the billing interval', async () => {
    const fetchMock = stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
      [`PATCH ${ORGANIZATION_PATH}`]: {
        status: 200,
        body: { organization: { ...ORGANIZATION, plan: 'max', billingInterval: 'annual' } },
      },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
    type('Plan', 'max');
    type('Periodo de pago', 'annual');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await screen.findByRole('status');
    const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
    expect(sentBody(fetchMock, index)).toEqual({ plan: 'max', billingInterval: 'annual' });
  });

  it('ends a trial once the Organization subscribes, and only then offers to', async () => {
    const onTrial = { ...ORGANIZATION, trialEndsAt: '2026-11-24T04:00:00.000Z' };
    const fetchMock = stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: onTrial } },
      [`PATCH ${ORGANIZATION_PATH}`]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Marcar como suscrita' }));

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`));
    const index = requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`);
    expect(sentBody(fetchMock, index)).toEqual({ trialEndsAt: null });
  });

  describe('custom contract', () => {
    const REQUESTED: PlatformOrganization = {
      ...ORGANIZATION,
      plan: 'scale',
      customPlanRequest: { transactions: 35_000, requestedAt: '2026-11-20T15:00:00.000Z' },
    };
    const open = (organization: PlatformOrganization = REQUESTED) => {
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        '/api/platform/billing/plans': { status: 200, body: { plans: PLANS } },
        [ORGANIZATION_PATH]: { status: 200, body: { organization } },
        [`PATCH ${ORGANIZATION_PATH}`]: { status: 200, body: { organization } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);
      return fetchMock;
    };
    const lastPatch = (fetchMock: ReturnType<typeof open>) =>
      sentBody(fetchMock, requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`));
    const section = async () =>
      (await screen.findByRole('heading', { name: 'Plan personalizado' })).closest('section')!;

    it('shows what the Organization asked for and starts from it, with the price the list gives', async () => {
      open();

      const custom = await section();
      expect(within(custom).getByText(/Pidió un plan personalizado de 35[.,]000/)).toBeDefined();
      expect(
        (within(custom).getByLabelText('Transacciones al mes') as HTMLInputElement).value,
      ).toBe('35000');
      // 7 steps of RD$2,000.
      expect(within(custom).getByText(/Vacío: el de la lista, RD\$14,000/)).toBeDefined();
    });

    it('assigns the plan at the size, at the list’s price unless another is agreed', async () => {
      const fetchMock = open();
      const custom = await section();

      fireEvent.click(within(custom).getByRole('button', { name: 'Asignar plan personalizado' }));
      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({ customContract: { transactions: 35_000 } });
    });

    it('sends the price an operator agrees', async () => {
      const fetchMock = open();
      const custom = await section();

      fireEvent.change(within(custom).getByLabelText('Precio al mes (opcional)'), {
        target: { value: '13500.50' },
      });
      fireEvent.click(within(custom).getByRole('button', { name: 'Asignar plan personalizado' }));

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({
        customContract: { transactions: 35_000, monthlyPrice: 13_500.5 },
      });
    });

    it('names a size that is not a step on its field, and sends nothing', async () => {
      const fetchMock = open();
      const custom = await section();

      fireEvent.change(within(custom).getByLabelText('Transacciones al mes'), {
        target: { value: '32000' },
      });
      fireEvent.click(within(custom).getByRole('button', { name: 'Asignar plan personalizado' }));

      expect(await within(custom).findByText(/múltiplos de 5000/)).toBeDefined();
      expect(requestsMade(fetchMock)).not.toContain(`PATCH ${ORGANIZATION_PATH}`);
    });

    it('declines the request', async () => {
      const fetchMock = open();
      const custom = await section();

      fireEvent.click(within(custom).getByRole('button', { name: 'Rechazar solicitud' }));

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({ customPlanRequest: null });
    });

    it('shows the contract it has, and offers to change it', async () => {
      open({
        ...ORGANIZATION,
        plan: 'custom',
        contract: {
          transactions: 40_000,
          monthlyPrice: 16_000,
          startedAt: '2026-11-01T04:00:00.000Z',
        },
      });

      const custom = await section();
      expect(
        within(custom).getByText(/40[.,]000 transacciones al mes por RD\$16,000/),
      ).toBeDefined();
      expect(within(custom).queryByRole('button', { name: 'Rechazar solicitud' })).toBeNull();
      expect(within(custom).getByRole('button', { name: 'Cambiar el contrato' })).toBeDefined();
    });

    it('is not offered to a partner', async () => {
      open({ ...ORGANIZATION, plan: 'partner' });

      await screen.findByRole('heading', { name: 'Descuento' });
      expect(screen.queryByRole('heading', { name: 'Plan personalizado' })).toBeNull();
    });
  });

  describe('discount', () => {
    /** Every discount is confirmed first, in a dialog that says what it means. */
    const confirmDiscount = async () =>
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Confirmar descuento',
      });
    const open = (organization: PlatformOrganization = ORGANIZATION, patched = organization) => {
      const fetchMock = stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization } },
        [`PATCH ${ORGANIZATION_PATH}`]: { status: 200, body: { organization: patched } },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);
      return fetchMock;
    };
    const lastPatch = (fetchMock: ReturnType<typeof open>) =>
      sentBody(fetchMock, requestsMade(fetchMock).indexOf(`PATCH ${ORGANIZATION_PATH}`));

    it('grants a percentage', async () => {
      const fetchMock = open();

      await screen.findByRole('heading', { name: 'Descuento' });
      type('Valor', '20');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar descuento' }));
      fireEvent.click(await confirmDiscount());

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({ discount: { kind: 'percent', value: 20 } });
    });

    it('grants an amount in pesos', async () => {
      const fetchMock = open();

      await screen.findByRole('heading', { name: 'Descuento' });
      type('Tipo de descuento', 'amount');
      type('Valor', '99.50');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar descuento' }));
      fireEvent.click(await confirmDiscount());

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({ discount: { kind: 'amount', value: 99.5 } });
    });

    it('is confirmed first, saying what it takes off, and changes nothing until it is', async () => {
      const fetchMock = open();

      await screen.findByRole('heading', { name: 'Descuento' });
      type('Valor', '20');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar descuento' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/20 % del precio del plan/)).toBeDefined();
      expect(within(dialog).queryByText(/no tendrá costo/)).toBeNull();
      expect(requestsMade(fetchMock)).not.toContain(`PATCH ${ORGANIZATION_PATH}`);

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(requestsMade(fetchMock)).not.toContain(`PATCH ${ORGANIZATION_PATH}`);
    });

    it('warns that 100% leaves nothing to pay, and that the card subscription ends', async () => {
      open();

      await screen.findByRole('heading', { name: 'Descuento' });
      type('Valor', '100');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar descuento' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/el plan no tendrá costo/)).toBeDefined();
      expect(within(dialog).getByText(/nunca se bloqueará por falta de pago/)).toBeDefined();
    });

    it('cannot be saved without a value, nor with one that is not a number', async () => {
      const fetchMock = open();

      await screen.findByRole('heading', { name: 'Descuento' });
      const save = screen.getByRole('button', { name: 'Guardar descuento' }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      type('Valor', 'veinte');
      expect(save.disabled).toBe(true);
      type('Valor', '20');
      expect(save.disabled).toBe(false);
      expect(requestsMade(fetchMock)).not.toContain(`PATCH ${ORGANIZATION_PATH}`);
    });

    it('starts from the discount the Organization has, and takes it away', async () => {
      const discounted = { ...ORGANIZATION, discount: { kind: 'amount', value: 100 } } as const;
      const fetchMock = open(discounted, ORGANIZATION);

      await screen.findByRole('heading', { name: 'Descuento' });
      expect((screen.getByLabelText('Tipo de descuento') as HTMLSelectElement).value).toBe(
        'amount',
      );
      expect((screen.getByLabelText('Valor') as HTMLInputElement).value).toBe('100');
      fireEvent.click(screen.getByRole('button', { name: 'Quitar descuento' }));

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain(`PATCH ${ORGANIZATION_PATH}`),
      );
      expect(lastPatch(fetchMock)).toEqual({ discount: null });
    });

    it('offers nothing to remove when there is no discount', async () => {
      open();

      await screen.findByRole('heading', { name: 'Descuento' });
      expect(screen.queryByRole('button', { name: 'Quitar descuento' })).toBeNull();
    });

    it('shows the API’s refusal next to the value', async () => {
      stubApi({
        ...SUBSCRIPTION_ROUTE,
        [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
        [`PATCH ${ORGANIZATION_PATH}`]: {
          status: 400,
          body: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Revise los datos ingresados.',
              fields: { discount: 'El monto no puede pasar del precio del plan (475).' },
            },
          },
        },
      });
      renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

      await screen.findByRole('heading', { name: 'Descuento' });
      type('Tipo de descuento', 'amount');
      type('Valor', '900');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar descuento' }));
      fireEvent.click(await confirmDiscount());

      expect(
        await screen.findByText('El monto no puede pasar del precio del plan (475).'),
      ).toBeDefined();
    });

    it.each([
      [
        'a custom plan',
        { ...ORGANIZATION, plan: 'custom' },
        /no tiene precio publicado que descontar/,
      ],
      [
        'a partner’s customer',
        { ...ORGANIZATION, partnerId: 'a'.repeat(24) },
        /precio de mayorista/,
      ],
    ] as const)('is not offered for %s', async (_name, organization, reason) => {
      open(organization);

      await screen.findByRole('heading', { name: 'Descuento' });
      expect(screen.getByText(reason)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Guardar descuento' })).toBeNull();
    });

    it('is offered for the partner plan, whose platform fee an operator may reduce or waive', async () => {
      open({ ...ORGANIZATION, plan: 'partner' });

      await screen.findByRole('heading', { name: 'Descuento' });
      expect(screen.getByRole('button', { name: 'Guardar descuento' })).toBeDefined();
    });
  });

  it('offers no trial to end for an Organization that has none', async () => {
    stubApi({
      ...SUBSCRIPTION_ROUTE,
      [ORGANIZATION_PATH]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    await screen.findByRole('heading', { name: 'Hotel Ejemplo SRL' });
    expect(screen.queryByRole('button', { name: 'Marcar como suscrita' })).toBeNull();
  });

  it('reports an unknown Organization', async () => {
    stubApi({
      [ORGANIZATION_PATH]: {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.' } },
      },
    });
    renderWithProviders(<OrganizationDetail id={ORGANIZATION.id} />);

    expect((await screen.findByRole('alert')).textContent).toBe('Recurso no encontrado.');
  });
});
