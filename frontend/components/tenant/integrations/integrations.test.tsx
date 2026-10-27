/** @vitest-environment jsdom */
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { IntegrationsView } from './integrations-view';

afterEach(() => {
  vi.unstubAllGlobals();
});

const key = {
  id: 'k1',
  name: 'Pilloto',
  prefix: 'bs_test_AbCd',
  createdAt: '2026-10-22T10:00:00.000Z',
};
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('IntegrationsView', () => {
  it('creates a key, showing it once, and revokes another', async () => {
    const fetchMock = stubApi({
      '/api/api-keys': { status: 200, body: { keys: [key] } },
      'POST /api/api-keys': {
        status: 201,
        body: { apiKey: { ...key, id: 'k2', name: 'Nueva' }, key: 'bs_test_SECRETSECRET' },
      },
      'POST /api/api-keys/k1/revoke': {
        status: 200,
        body: { apiKey: { ...key, revokedAt: '2026-10-22T11:00:00.000Z' } },
      },
      '/api/webhook': { status: 200, body: { webhook: null, deliveries: [] } },
    });
    renderAsTenantPage(<IntegrationsView />);

    expect(await screen.findByText('bs_test_AbCd…')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Crear clave' }));
    expect(await screen.findByText('Ingrese un nombre.')).toBeDefined();
    change('Nombre de la clave', 'Nueva');
    fireEvent.click(screen.getByRole('button', { name: 'Crear clave' }));

    expect(await screen.findByText('bs_test_SECRETSECRET')).toBeDefined();
    expect(screen.getByText('Cópiela ahora: no se vuelve a mostrar.')).toBeDefined();
    const created = requestsMade(fetchMock).indexOf('POST /api/api-keys');
    expect(sentBody(fetchMock, created)).toEqual({ name: 'Nueva' });

    const row = screen.getByText('Pilloto').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Revocar' }));
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/api-keys/k1/revoke'),
    );
  });

  it('registers the webhook, refusing a URL that is not https before sending, and shows its secret once', async () => {
    const fetchMock = stubApi({
      '/api/api-keys': { status: 200, body: { keys: [] } },
      '/api/webhook': {
        status: 200,
        body: {
          webhook: null,
          deliveries: [
            {
              id: 'd1',
              eventId: 'e1',
              type: 'document.accepted',
              status: 'failed',
              attempts: 10,
              lastError: 'The consumer answered 500',
              createdAt: '2026-10-22T10:00:00.000Z',
            },
          ],
        },
      },
      'PUT /api/webhook': {
        status: 200,
        body: {
          webhook: { url: 'https://hooks.example.com/bs', createdAt: '2026-10-22T10:00:00.000Z' },
          secret: 'whsec_SECRET',
        },
      },
    });
    renderAsTenantPage(<IntegrationsView />);

    expect(await screen.findByText('Fallido')).toBeDefined();
    expect(screen.getByText('The consumer answered 500')).toBeDefined();
    change('URL del webhook', 'http://hooks.example.com/bs');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar URL' }));
    expect(await screen.findByText('La URL debe ser https.')).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain('PUT /api/webhook');

    change('URL del webhook', 'https://hooks.example.com/bs');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar URL' }));

    expect(await screen.findByText('whsec_SECRET')).toBeDefined();
  });
});
