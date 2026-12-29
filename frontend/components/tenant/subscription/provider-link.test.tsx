/** @vitest-environment jsdom */
import type { OrganizationProvider } from '@billingsoft/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { ProviderLink } from './provider-link';

afterEach(() => {
  vi.unstubAllGlobals();
});

const REQUEST = {
  id: 'r1',
  provider: 'Socio, S.R.L.',
  requestedAt: '2026-12-29T14:00:00.000Z',
  expiresAt: '2027-01-05T14:00:00.000Z',
};
const NONE: OrganizationProvider = {
  provider: null,
  requests: [],
  paidThrough: null,
  usesApi: false,
  canDecide: true,
};
const serve = (body: OrganizationProvider) =>
  stubApi({
    '/api/provider': { status: 200, body },
    'POST /api/provider/requests/r1/approve': { status: 204 },
    'POST /api/provider/requests/r1/reject': { status: 204 },
    'DELETE /api/provider': { status: 204 },
  });

describe('ProviderLink', () => {
  it('approves a request only after saying what changes', async () => {
    const fetchMock = serve({
      ...NONE,
      requests: [REQUEST],
      usesApi: true,
      paidThrough: '2027-02-10T04:00:00.000Z',
    });
    renderAsTenantPage(<ProviderLink />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar y aprobar' }));
    expect(screen.getByText(/podrá emitir comprobantes/)).toBeDefined();
    expect(screen.getByText(/Su plan está pagado hasta el/)).toBeDefined();
    expect(screen.getByText(/claves de API/)).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain('POST /api/provider/requests/r1/approve');
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/provider/requests/r1/approve'),
    );
  });

  it('rejects a request, and leaves the answer to the owner', async () => {
    const fetchMock = serve({ ...NONE, requests: [REQUEST] });
    const { unmount } = renderAsTenantPage(<ProviderLink />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rechazar' }));
    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/provider/requests/r1/reject'),
    );
    unmount();
    serve({ ...NONE, requests: [REQUEST], canDecide: false });
    renderAsTenantPage(<ProviderLink />);
    expect(await screen.findByText(/Solo el dueño/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Rechazar' })).toBeNull();
  });

  it('ends the link after confirming, and shows nothing when there is none', async () => {
    const fetchMock = serve({
      ...NONE,
      provider: { name: 'Socio, S.R.L.', since: '2026-12-29T14:00:00.000Z' },
    });
    const { unmount } = renderAsTenantPage(<ProviderLink />);
    fireEvent.click(await screen.findByRole('button', { name: 'Desvincular' }));
    expect(requestsMade(fetchMock)).not.toContain('DELETE /api/provider');
    fireEvent.click(screen.getByRole('button', { name: 'Sí, desvincular' }));
    await waitFor(() => expect(requestsMade(fetchMock)).toContain('DELETE /api/provider'));
    unmount();

    const empty = serve(NONE);
    const { container } = renderAsTenantPage(<ProviderLink />);
    await waitFor(() => expect(requestsMade(empty)).toContain('GET /api/provider'));
    expect(container.textContent).not.toContain('Proveedor');
  });
});
