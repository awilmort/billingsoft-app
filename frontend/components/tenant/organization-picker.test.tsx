/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, UNAUTHENTICATED } from '@/test/api-stub';
import { ALFA, BETA, meBody } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { OrganizationPicker } from './organization-picker';

const router = { replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

beforeEach(() => {
  router.replace.mockReset();
  window.history.pushState({}, '', '/seleccionar-organizacion');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OrganizationPicker', () => {
  it("lists the user's Organizations; picking one selects it and continues to next", async () => {
    const fetchMock = stubApi({
      '/api/me': { status: 200, body: meBody({ organizations: [ALFA, BETA], active: null }) },
      'POST /api/auth/active-organization': { status: 204 },
    });
    renderWithProviders(<OrganizationPicker next="/roles" />);

    expect(await screen.findByText('Elija una organización')).toBeDefined();
    expect(screen.getByText('RNC 101000002')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Beta SRL/ }));

    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/roles'));
    const index = requestsMade(fetchMock).indexOf('POST /api/auth/active-organization');
    expect(sentBody(fetchMock, index)).toEqual({ organizationId: BETA.id });
  });

  it('continues to the home page when next is missing or foreign', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ organizations: [ALFA, BETA], active: null }) },
      'POST /api/auth/active-organization': { status: 204 },
    });
    renderWithProviders(<OrganizationPicker next="https://evil.example" />);

    fireEvent.click(await screen.findByRole('button', { name: /Alfa SRL/ }));

    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  });

  it('shows why a pick was refused, and stays', async () => {
    stubApi({
      '/api/me': { status: 200, body: meBody({ organizations: [ALFA, BETA], active: null }) },
      'POST /api/auth/active-organization': {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.' } },
      },
    });
    renderWithProviders(<OrganizationPicker />);

    fireEvent.click(await screen.findByRole('button', { name: /Alfa SRL/ }));

    expect((await screen.findByRole('alert')).textContent).toBe('Recurso no encontrado.');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('sends a visitor without a session to log in first', async () => {
    stubApi({ '/api/me': UNAUTHENTICATED });
    renderWithProviders(<OrganizationPicker />);

    await vi.waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/login?next=%2Fseleccionar-organizacion'),
    );
  });
});
