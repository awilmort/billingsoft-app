/** @vitest-environment jsdom */
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ApiStatus } from './api-status';

function stubFetch(response: { status: number; body: unknown } | Error) {
  vi.stubGlobal(
    'fetch',
    response instanceof Error
      ? vi.fn().mockRejectedValue(response)
      : vi.fn().mockResolvedValue(
          new Response(JSON.stringify(response.body), {
            status: response.status,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
  );
}

describe('ApiStatus', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a loading state, then the API, database and DGII environment', async () => {
    stubFetch({ status: 200, body: { status: 'ok', mongo: 'up', dgiiEnvironment: 'testecf' } });

    renderWithProviders(<ApiStatus />);

    expect(screen.getByText(/verificando/i)).toBeDefined();
    expect(await screen.findByText('testecf')).toBeDefined();
    expect(screen.getAllByText('En línea')).toHaveLength(2);
  });

  it('calls the same-origin /api/health endpoint', async () => {
    stubFetch({ status: 200, body: { status: 'ok', mongo: 'up', dgiiEnvironment: 'testecf' } });

    renderWithProviders(<ApiStatus />);
    await screen.findByText('testecf');

    expect(fetch).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('reports the database as down when the API answers 503', async () => {
    stubFetch({
      status: 503,
      body: { status: 'degraded', mongo: 'down', dgiiEnvironment: 'certecf' },
    });

    renderWithProviders(<ApiStatus />);

    expect(await screen.findByText('certecf')).toBeDefined();
    expect(screen.getByText('Sin conexión')).toBeDefined();
  });

  it('reports the API as unreachable when the request fails', async () => {
    stubFetch(new Error('Failed to fetch'));

    renderWithProviders(<ApiStatus />);

    expect(await screen.findByText('Sin conexión')).toBeDefined();
    expect(screen.queryByText('Base de datos')).toBeNull();
  });

  it('reports the API as unreachable when the response breaks the shared contract', async () => {
    stubFetch({ status: 200, body: { status: 'ok' } });

    renderWithProviders(<ApiStatus />);

    expect(await screen.findByText('Sin conexión')).toBeDefined();
  });
});
