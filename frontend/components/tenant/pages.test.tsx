/** @vitest-environment jsdom */
import type { Permission } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '@/test/api-stub';
import { meBody } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { Can, RequirePermission } from './can';
import { DashboardHome } from './dashboard-home';
import { RolesView } from './roles-view';
import { TenantSessionProvider } from './tenant-session';

const HEALTH = { status: 200, body: { status: 'ok', mongo: 'up', dgiiEnvironment: 'testecf' } };

/** Renders `ui` as a page inside the shell would see it: for a session granting `permissions`. */
function renderAsPage(
  ui: ReactNode,
  {
    permissions = [] as Permission[],
    emailVerified = true,
    role,
  }: {
    permissions?: Permission[];
    emailVerified?: boolean;
    role?: { name: string; isSystem: boolean };
  } = {},
) {
  const me = meBody({ permissions, emailVerified, role });
  return renderWithProviders(
    <TenantSessionProvider value={{ me, organization: me.activeOrganization! }}>
      {ui}
    </TenantSessionProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Can', () => {
  it('shows its content only when the permission is granted', () => {
    renderAsPage(
      <>
        <Can permission="billing.reports.view">
          <p>reportes</p>
        </Can>
        <Can permission="billing.certificates.manage" fallback={<p>sin acceso</p>}>
          <p>certificado</p>
        </Can>
      </>,
      { permissions: ['billing.reports.view'] },
    );

    expect(screen.getByText('reportes')).toBeDefined();
    expect(screen.queryByText('certificado')).toBeNull();
    expect(screen.getByText('sin acceso')).toBeDefined();
  });
});

describe('RequirePermission', () => {
  it('explains instead of showing a page the role does not grant', () => {
    renderAsPage(
      <RequirePermission permission="billing.roles">
        <p>página</p>
      </RequirePermission>,
    );

    expect(screen.getByRole('heading', { name: 'Acceso restringido' })).toBeDefined();
    expect(screen.queryByText('página')).toBeNull();
  });
});

describe('RolesView', () => {
  it("renders the API's catalog, marking what the role grants", async () => {
    const fetchMock = stubApi({
      '/api/permissions': {
        status: 200,
        body: { permissions: ['billing.invoices.view', 'billing.certificates.manage'] },
      },
    });
    renderAsPage(<RolesView />, { permissions: ['billing.roles', 'billing.invoices.view'] });

    const view = await screen.findByText('Ver comprobantes');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/permissions');
    expect(within(view.closest('li')!).getByText('Concedido')).toBeDefined();
    const certificate = screen.getByText('Gestionar el certificado digital').closest('li')!;
    expect(within(certificate).getByText('No concedido')).toBeDefined();
    // Only what the catalog lists: nothing is hardcoded on this side.
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('DashboardHome', () => {
  it('greets the user and shows their Organization, role and the system status', async () => {
    stubApi({ '/api/health': HEALTH });
    renderAsPage(<DashboardHome />);

    expect(screen.getByRole('heading', { name: 'Hola, Ana' })).toBeDefined();
    expect(screen.getByText('Está trabajando en Alfa SRL.')).toBeDefined();
    expect(screen.getByText('Administrador')).toBeDefined();
    expect(await screen.findByText('testecf')).toBeDefined();
  });

  it('names the certification role in the reader’s language', async () => {
    stubApi({ '/api/health': HEALTH });
    renderAsPage(<DashboardHome />, { role: { name: 'certifier', isSystem: true } });

    expect(screen.getByText('Certificación')).toBeDefined();
  });

  it('offers to send a verification link while the email is unverified', async () => {
    stubApi({ '/api/health': HEALTH, 'POST /api/auth/email-verification': { status: 204 } });
    renderAsPage(<DashboardHome />, { emailVerified: false });

    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace de verificación' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/Le enviamos un enlace/);
  });
});
