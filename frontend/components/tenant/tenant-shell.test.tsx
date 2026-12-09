/** @vitest-environment jsdom */
import type { Permission } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, UNAUTHENTICATED } from '@/test/api-stub';
import { ALFA, BETA, meBody } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { usePermission } from './tenant-session';
import { TenantShell } from './tenant-shell';

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

const HEALTH = { status: 200, body: { status: 'ok', mongo: 'up', dgiiEnvironment: 'testecf' } };

/** A page inside the shell that shows which Organization it sees. */
function Page() {
  return <p>Contenido de la página</p>;
}

beforeEach(() => {
  router.replace.mockReset();
  router.refresh.mockReset();
  window.history.pushState({}, '', '/roles?tab=1');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

describe('TenantShell', () => {
  it('goes straight to the page for a user with one Organization', async () => {
    stubApi({ '/api/me': { status: 200, body: meBody() }, '/api/health': HEALTH });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect(await screen.findByText('Contenido de la página')).toBeDefined();
    expect(screen.getAllByText('Alfa SRL').length).toBeGreaterThan(0);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('sends a user with several Organizations and none chosen to the picker, then back', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ organizations: [ALFA, BETA], active: null }) },
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await vi.waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/seleccionar-organizacion?next=%2Froles%3Ftab%3D1',
      ),
    );
    expect(screen.queryByText('Contenido de la página')).toBeNull();
  });

  it('sends a visitor without a session to the login page, to come back afterwards', async () => {
    stubApi({ '/api/me': UNAUTHENTICATED });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await vi.waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/login?next=%2Froles%3Ftab%3D1'),
    );
    expect(screen.queryByText('Contenido de la página')).toBeNull();
  });

  it('explains when the user belongs to no Organization', async () => {
    stubApi({ '/api/me': { status: 200, body: meBody({ organizations: [], active: null }) } });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect(await screen.findByText('Sin organizaciones')).toBeDefined();
    expect(screen.queryByText('Contenido de la página')).toBeNull();
  });

  it('offers a retry when the API cannot be reached', async () => {
    stubApi({ '/api/me': { status: 503 } });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeDefined();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('shows navigation the role grants, and hides the rest', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ permissions: ['billing.invoices.view'] }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    expect(screen.getByRole('link', { name: 'Inicio' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Seguridad' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Comprobantes' }).getAttribute('href')).toBe(
      '/comprobantes',
    );
    for (const hidden of [
      'Roles y permisos',
      'Clientes',
      'Secuencias',
      'Certificado',
      'Recibidos',
    ]) {
      expect(screen.queryByRole('link', { name: hidden }), hidden).toBeNull();
    }
  });

  it('shows a user who may only manage the certificate and the certification just those, besides home and security', async () => {
    stubApi({
      '/api/me': {
        status: 200,
        body: meBody({
          permissions: ['billing.certificates.manage', 'billing.certification.manage'],
          role: { name: 'Certificaciones', isSystem: false },
          apiAccess: false,
        }),
      },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    const nav = within(screen.getByRole('navigation'));
    expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Inicio',
      'Certificado',
      'Certificación',
      'Seguridad',
    ]);
  });

  it('offers the subscription to those who manage it, and integrations only where the plan has the API', async () => {
    const shell = (apiAccess: boolean) => {
      stubApi({
        '/api/me': {
          status: 200,
          body: meBody({
            permissions: ['billing.api.manage', 'billing.subscription.manage'],
            apiAccess,
          }),
        },
        '/api/health': HEALTH,
      });
      return renderWithProviders(
        <TenantShell>
          <Page />
        </TenantShell>,
      );
    };

    const withApi = shell(true);
    await screen.findByText('Contenido de la página');
    expect(screen.getByRole('link', { name: 'Suscripción' }).getAttribute('href')).toBe(
      '/suscripcion',
    );
    expect(screen.getByRole('link', { name: 'Integraciones' })).toBeDefined();
    withApi.unmount();

    shell(false);
    await screen.findByText('Contenido de la página');
    expect(screen.getByRole('link', { name: 'Suscripción' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Integraciones' })).toBeNull();
  });

  it('offers the Organizaciones page to a partner that manages its subscription, and to no one else', async () => {
    const shell = (isPartner: boolean, permissions: Permission[]) => {
      stubApi({
        '/api/me': { status: 200, body: meBody({ permissions, isPartner }) },
        '/api/health': HEALTH,
      });
      return renderWithProviders(
        <TenantShell>
          <Page />
        </TenantShell>,
      );
    };

    const partner = shell(true, ['billing.subscription.manage']);
    await screen.findByText('Contenido de la página');
    expect(screen.getByRole('link', { name: 'Organizaciones' }).getAttribute('href')).toBe(
      '/organizaciones',
    );
    partner.unmount();

    const staff = shell(true, ['billing.invoices.view']);
    await screen.findByText('Contenido de la página');
    expect(screen.queryByRole('link', { name: 'Organizaciones' })).toBeNull();
    staff.unmount();

    shell(false, ['billing.subscription.manage']);
    await screen.findByText('Contenido de la página');
    expect(screen.queryByRole('link', { name: 'Organizaciones' })).toBeNull();
  });

  it('hides the subscription from a role that does not manage it', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ permissions: ['billing.settings.manage'] }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    expect(screen.queryByRole('link', { name: 'Suscripción' })).toBeNull();
  });

  it('shows the certificate page, and warns when the Organization cannot sign, to its managers', async () => {
    const fetchMock = stubApi({
      '/api/me': {
        status: 200,
        body: meBody({ permissions: ['billing.certificates.manage'] }),
      },
      '/api/health': HEALTH,
      '/api/certificates': { status: 200, body: { active: null, superseded: [] } },
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect((await screen.findByRole('link', { name: 'Certificado' })).getAttribute('href')).toBe(
      '/certificado',
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      'La organización no tiene un certificado digital',
    );
    expect(requestsMade(fetchMock)).toContain('GET /api/certificates');
  });

  it('shows received documents to those who may see them', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ permissions: ['billing.received.view'] }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect((await screen.findByRole('link', { name: 'Recibidos' })).getAttribute('href')).toBe(
      '/recibidos',
    );
  });

  it('never asks for the certificate without the permission to manage it', async () => {
    const fetchMock = stubApi({
      '/api/me': { status: 200, body: meBody({ permissions: ['billing.invoices.view'] }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    expect(requestsMade(fetchMock)).not.toContain('GET /api/certificates');
  });

  it('shows customers and sequences to those who manage them', async () => {
    stubApi({
      '/api/me': {
        status: 200,
        body: meBody({ permissions: ['billing.customers.manage', 'billing.sequences.manage'] }),
      },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect(await screen.findByRole('link', { name: 'Clientes' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Secuencias' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Comprobantes' })).toBeNull();
  });

  it('shows the roles page in the navigation to those who manage roles', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ permissions: ['billing.roles'] }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    expect(await screen.findByRole('link', { name: 'Roles y permisos' })).toBeDefined();
  });

  it('signs out and returns to the login page', async () => {
    const fetchMock = stubApi({
      '/api/me': { status: 200, body: meBody() },
      '/api/health': HEALTH,
      'POST /api/auth/logout': { status: 204 },
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    openMenu('Menú de la cuenta');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cerrar sesión' }));

    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
    expect(requestsMade(fetchMock)).toContain('POST /api/auth/logout');
  });
});

describe('the org-switcher', () => {
  it('is not offered to a user with a single Organization', async () => {
    stubApi({ '/api/me': { status: 200, body: meBody() }, '/api/health': HEALTH });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    expect(screen.queryByRole('button', { name: 'Cambiar de organización' })).toBeNull();
  });

  it('switches Organization in place: the data updates, no navigation, no new sign-in', async () => {
    let active = ALFA;
    const fetchMock = stubApi({
      '/api/me': () => ({
        status: 200,
        body: meBody({ organizations: [ALFA, BETA], active }),
      }),
      '/api/health': HEALTH,
      'POST /api/auth/active-organization': () => {
        active = BETA;
        return { status: 204 };
      },
    });
    function ActiveName() {
      // Any page reading the session sees the new Organization once it is switched.
      return <p data-testid="page-permission">{String(usePermission('billing.roles'))}</p>;
    }
    renderWithProviders(
      <TenantShell>
        <ActiveName />
      </TenantShell>,
    );

    await screen.findByTestId('page-permission');
    const switcher = screen.getByRole('button', { name: 'Cambiar de organización' });
    expect(within(switcher).getByText('Alfa SRL')).toBeDefined();

    openMenu('Cambiar de organización');
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Beta SRL/ }));

    await vi.waitFor(() =>
      expect(
        within(screen.getByRole('button', { name: 'Cambiar de organización' })).getByText(
          'Beta SRL',
        ),
      ).toBeDefined(),
    );
    const switchIndex = requestsMade(fetchMock).indexOf('POST /api/auth/active-organization');
    expect(sentBody(fetchMock, switchIndex)).toEqual({ organizationId: BETA.id });
    expect(requestsMade(fetchMock).slice(switchIndex + 1)).toContain('GET /api/me');
    expect(requestsMade(fetchMock)).not.toContain('POST /api/auth/login');
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/roles');
  });

  it('does nothing when the current Organization is picked again', async () => {
    const fetchMock = stubApi({
      '/api/me': { status: 200, body: meBody({ organizations: [ALFA, BETA], active: ALFA }) },
      '/api/health': HEALTH,
    });
    renderWithProviders(
      <TenantShell>
        <Page />
      </TenantShell>,
    );

    await screen.findByText('Contenido de la página');
    openMenu('Cambiar de organización');
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Alfa SRL/ }));

    expect(requestsMade(fetchMock)).not.toContain('POST /api/auth/active-organization');
  });
});
