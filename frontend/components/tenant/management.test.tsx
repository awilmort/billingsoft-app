/** @vitest-environment jsdom */
import type { Dashboard, TeamMember } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { DashboardSummary } from './dashboard-summary';
import { OrganizationSettingsView } from './settings/organization-settings';
import { UsersView } from './users/users-view';

afterEach(() => {
  vi.unstubAllGlobals();
});

const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('DashboardSummary', () => {
  const document = {
    id: 'd1',
    type: '31' as const,
    encf: 'E310000000001',
    issuedOn: '2026-10-22',
    total: '2950.00',
    status: 'rejected' as const,
    createdAt: '2026-10-22T14:00:00.000Z',
  };
  const summary: Dashboard = {
    dgii: { environment: 'testecf' },
    documents: { recent: [document], awaitingDgii: 2, rejected: 1, attention: [document] },
    sequences: [{ documentType: '31', remaining: 5, health: 'low', expiresOn: '2027-12-31' }],
    certificate: { state: 'expiring', validTo: '2026-11-10T00:00:00.000Z' },
    approvals: { awaiting: 3 },
  };

  it('shows what needs attention, sequence health, the certificate and pending approvals', async () => {
    stubApi({ '/api/dashboard': { status: 200, body: summary } });
    renderAsTenantPage(<DashboardSummary />);

    expect(await screen.findByText('2 comprobantes esperan a la DGII')).toBeDefined();
    expect(screen.getByText('1 rechazado')).toBeDefined();
    expect(screen.getAllByRole('link', { name: 'E310000000001' })[0]!.getAttribute('href')).toBe(
      '/comprobantes/d1',
    );
    const sequence = screen.getByText(/31 · Factura de crédito fiscal/).closest('li')!;
    expect(within(sequence).getByText('Por agotarse')).toBeDefined();
    expect(within(sequence).getByText('5')).toBeDefined();
    expect(screen.getByText('Por vencer')).toBeDefined();
    expect(screen.getByText('3 esperan su decisión')).toBeDefined();
    expect(screen.getByText('Ambiente: testecf')).toBeDefined();
  });

  it('shows only the sections the API sent', async () => {
    stubApi({ '/api/dashboard': { status: 200, body: { dgii: summary.dgii } } });
    renderAsTenantPage(<DashboardSummary />);

    await screen.findByText('Ambiente: testecf');
    for (const hidden of [
      'Requiere atención',
      'Secuencias',
      'Certificado digital',
      'Documentos recibidos',
    ]) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
  });
});

describe('OrganizationSettingsView', () => {
  const organization = {
    rnc: '101000001',
    razonSocial: 'Alfa SRL',
    address: 'Calle 1',
    defaultTax: 'itbis18' as const,
  };

  it('saves the details', async () => {
    const fetchMock = stubApi({
      '/api/organization': { status: 200, body: { organization } },
      'PUT /api/organization': {
        status: 200,
        body: { organization: { ...organization, tradeName: 'Alfa', defaultTax: 'exempt' } },
      },
    });
    renderAsTenantPage(<OrganizationSettingsView />);

    await screen.findByDisplayValue('Alfa SRL');
    expect((screen.getByLabelText('RNC') as HTMLInputElement).readOnly).toBe(true);
    change('Nombre comercial', 'Alfa');
    change('Impuesto por defecto de una línea nueva', 'exempt');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect((await screen.findByRole('status')).textContent).toBe('Configuración guardada.');
    const index = requestsMade(fetchMock).indexOf('PUT /api/organization');
    expect(sentBody(fetchMock, index)).toEqual({
      razonSocial: 'Alfa SRL',
      tradeName: 'Alfa',
      address: 'Calle 1',
      defaultTax: 'exempt',
      pricesIncludeTax: false,
      legalTip: false,
      fees: [],
    });
  });

  it('saves what a new invoice starts with, and the named fees', async () => {
    const fetchMock = stubApi({
      '/api/organization': { status: 200, body: { organization } },
      'PUT /api/organization': { status: 200, body: { organization } },
    });
    renderAsTenantPage(<OrganizationSettingsView />);

    await screen.findByDisplayValue('Alfa SRL');
    fireEvent.click(screen.getByLabelText('Los precios incluyen ITBIS'));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Cobrar la propina legal \(10%\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Agregar descuento o cargo guardado' }));
    change('Concepto', 'Empaque');
    change('Tipo', 'surcharge');
    change('Se expresa como', 'amount');
    change('Valor', '25');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect((await screen.findByRole('status')).textContent).toBe('Configuración guardada.');
    const index = requestsMade(fetchMock).indexOf('PUT /api/organization');
    expect(sentBody(fetchMock, index)).toMatchObject({
      pricesIncludeTax: true,
      legalTip: true,
      fees: [
        { kind: 'surcharge', description: 'Empaque', tax: 'itbis18', mode: 'amount', value: '25' },
      ],
    });
  });

  it('shows the saved fees, and takes one away', async () => {
    const fee = {
      kind: 'discount' as const,
      description: 'Cortesía',
      tax: 'itbis18' as const,
      mode: 'percent' as const,
      value: '10',
    };
    const fetchMock = stubApi({
      '/api/organization': {
        status: 200,
        body: { organization: { ...organization, fees: [fee] } },
      },
      'PUT /api/organization': { status: 200, body: { organization } },
    });
    renderAsTenantPage(<OrganizationSettingsView />);

    expect(((await screen.findByLabelText('Concepto')) as HTMLInputElement).value).toBe('Cortesía');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar el descuento o cargo 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByRole('status');
    const index = requestsMade(fetchMock).indexOf('PUT /api/organization');
    expect(sentBody(fetchMock, index)).toMatchObject({ fees: [] });
  });

  it('requires the address before sending anything', async () => {
    const fetchMock = stubApi({ '/api/organization': { status: 200, body: { organization } } });
    renderAsTenantPage(<OrganizationSettingsView />);

    await screen.findByDisplayValue('Calle 1');
    change('Dirección', '');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Ingrese la dirección.')).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain('PUT /api/organization');
  });
});

describe('UsersView', () => {
  const roles = [
    { id: '0123456789abcdef01234561', name: 'admin', isSystem: true },
    { id: '0123456789abcdef01234562', name: 'staff', isSystem: true },
  ];
  const member = (changes: Partial<TeamMember>): TeamMember => ({
    userId: 'u2',
    name: 'Luis Gómez',
    email: 'luis@example.com',
    roleId: roles[1]!.id,
    roleName: 'staff',
    isOrgOwner: false,
    isActive: true,
    pending: false,
    ...changes,
  });
  // The session's own user (`u1`, from the test fixtures) is the owner.
  const owner = member({
    userId: 'u1',
    name: 'Ana',
    email: 'ana@example.com',
    roleName: 'admin',
    isOrgOwner: true,
  });

  it('invites someone with a role', async () => {
    const fetchMock = stubApi({
      '/api/users': { status: 200, body: { members: [owner], roles, invitations: [] } },
      'POST /api/users': {
        status: 201,
        body: {
          invitation: {
            id: 'i1',
            name: 'Luis Gómez',
            email: 'luis@example.com',
            roleId: roles[1]!.id,
            roleName: 'staff',
            invitedAt: '2026-11-19T12:00:00.000Z',
            expiresAt: '2026-11-26T12:00:00.000Z',
          },
        },
      },
    });
    renderAsTenantPage(<UsersView />);

    await screen.findByRole('button', { name: 'Invitar' });
    fireEvent.click(screen.getByRole('button', { name: 'Invitar' }));
    expect(await screen.findByText('Ingrese el nombre.')).toBeDefined();
    expect(screen.getByText('Elija un rol.')).toBeDefined();

    const form = within(screen.getByRole('button', { name: 'Invitar' }).closest('form')!);
    fireEvent.change(form.getByLabelText('Nombre'), { target: { value: 'Luis Gómez' } });
    fireEvent.change(form.getByLabelText('Correo'), { target: { value: 'luis@example.com' } });
    fireEvent.change(form.getByLabelText('Rol'), { target: { value: roles[1]!.id } });
    fireEvent.click(form.getByRole('button', { name: 'Invitar' }));

    // The same words whether or not the address has an account: the API never says.
    expect((await screen.findByRole('status')).textContent).toMatch(/enviamos la invitación/);
    const index = requestsMade(fetchMock).indexOf('POST /api/users');
    expect(sentBody(fetchMock, index)).toEqual({
      name: 'Luis Gómez',
      email: 'luis@example.com',
      roleId: roles[1]!.id,
    });
  });

  describe('invitations waiting', () => {
    const invitation = {
      id: 'i1',
      name: 'Luis Gómez',
      email: 'luis@example.com',
      roleId: roles[1]!.id,
      roleName: 'staff',
      invitedAt: '2026-11-19T12:00:00.000Z',
      expiresAt: '2026-11-26T12:00:00.000Z',
    };
    const waiting = () =>
      stubApi({
        '/api/users': { status: 200, body: { members: [owner], roles, invitations: [invitation] } },
        'POST /api/users': { status: 201, body: { invitation } },
        'DELETE /api/users/invitations/i1': { status: 204 },
      });
    const rowOfInvitation = async () =>
      (await screen.findByText('luis@example.com')).closest('tr')!;

    it('are listed with when they expire', async () => {
      waiting();
      renderAsTenantPage(<UsersView />);

      expect(within(await rowOfInvitation()).getByText(/Pendiente · vence el/)).toBeDefined();
    });

    it('can be sent again: the same person and role, a new link', async () => {
      const fetchMock = waiting();
      renderAsTenantPage(<UsersView />);

      fireEvent.click(within(await rowOfInvitation()).getByRole('button', { name: 'Reenviar' }));

      await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/users'));
      expect(sentBody(fetchMock, requestsMade(fetchMock).indexOf('POST /api/users'))).toEqual({
        name: 'Luis Gómez',
        email: 'luis@example.com',
        roleId: roles[1]!.id,
      });
    });

    it('can be cancelled', async () => {
      const fetchMock = waiting();
      renderAsTenantPage(<UsersView />);

      fireEvent.click(within(await rowOfInvitation()).getByRole('button', { name: 'Cancelar' }));

      await vi.waitFor(() =>
        expect(requestsMade(fetchMock)).toContain('DELETE /api/users/invitations/i1'),
      );
    });
  });

  it('changes a role and deactivates a member, but offers nothing on the owner', async () => {
    const fetchMock = stubApi({
      '/api/users': {
        status: 200,
        body: { members: [owner, member({})], roles, invitations: [] },
      },
      'PATCH /api/users/u2': { status: 200, body: { member: member({}) } },
    });
    renderAsTenantPage(<UsersView />);

    const row = (await screen.findByText('luis@example.com')).closest('tr')!;
    fireEvent.change(within(row).getByLabelText('Rol de Luis Gómez'), {
      target: { value: roles[0]!.id },
    });
    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('PATCH /api/users/u2'));
    await vi.waitFor(() =>
      expect((within(row).getByLabelText('Rol de Luis Gómez') as HTMLSelectElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Desactivar' }));

    await vi.waitFor(() =>
      expect(requestsMade(fetchMock).filter((r) => r === 'PATCH /api/users/u2')).toHaveLength(2),
    );
    const bodies = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'PATCH')
      .map(([, init]) => JSON.parse(init!.body as string) as unknown);
    expect(bodies).toEqual([{ roleId: roles[0]!.id }, { isActive: false }]);
    const ownerRow = screen.getByText('Ana').closest('tr')!;
    expect(within(ownerRow).getByText('Propietario')).toBeDefined();
    expect(within(ownerRow).queryByRole('button')).toBeNull();
  });
});
