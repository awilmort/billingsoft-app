import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, isUnauthenticated, marketingApi, platformApi } from './api';

function stubFetch(status: number, body?: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api', () => {
  it('calls the same-origin API with the CSRF header and a JSON body', async () => {
    const fetchMock = stubFetch(204);

    await api.login({ email: 'ana@example.com', password: 'secret' });

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'ana@example.com', password: 'secret' }),
    });
  });

  it('turns the shared error body into an ApiError with its field messages', async () => {
    stubFetch(400, {
      error: { code: 'VALIDATION_ERROR', message: 'Revise los datos.', fields: { email: 'Mal' } },
    });

    const error = await api.login({ email: 'x', password: 'y' }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: { email: 'Mal' },
    });
    expect(errorMessage(error, 'fallback')).toBe('Revise los datos.');
  });

  it('reports an unreadable error body generically', async () => {
    stubFetch(502);

    const error = await api.logout().catch((err: unknown) => err);

    expect(error).toMatchObject({ status: 502, code: 'INTERNAL_ERROR' });
    expect(errorMessage(error, 'Algo falló.')).toBe('Algo falló.');
  });

  it('validates successful bodies against the shared contract', async () => {
    stubFetch(200, { user: { id: '1' } });

    await expect(api.me()).rejects.toThrow();
  });
});

describe('the platform and marketing calls', () => {
  it('reach their own route families', async () => {
    const fetchMock = stubFetch(204);

    await platformApi.login({ email: 'ops@example.com', password: 'x' });
    await marketingApi.contact({
      name: 'Ana',
      email: 'ana@example.com',
      message: 'Quisiera una demo.',
      locale: 'es',
    });
    await api.selectOrganization('0123456789abcdef01234567');

    expect(fetchMock.mock.calls.map(([url, init]) => [url, (init as RequestInit).method])).toEqual([
      ['/api/platform/auth/login', 'POST'],
      ['/api/contact', 'POST'],
      ['/api/auth/active-organization', 'POST'],
    ]);
  });

  it('escapes an Organization id in its path', async () => {
    const fetchMock = stubFetch(404, { error: { code: 'NOT_FOUND', message: 'No.' } });

    await platformApi.organization('../me').catch(() => undefined);

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/platform/organizations/..%2Fme');
  });

  it('sends a PATCH with only the changes', async () => {
    const fetchMock = stubFetch(404, { error: { code: 'NOT_FOUND', message: 'No.' } });

    await platformApi.updateOrganization('abc', { isActive: false }).catch(() => undefined);

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ isActive: false }),
    });
  });
});

describe('errorMessage', () => {
  it("uses the caller's fallback for errors that are not from the API", () => {
    expect(errorMessage(new TypeError('Failed to fetch'), 'Algo falló.')).toBe('Algo falló.');
  });
});

describe('isUnauthenticated', () => {
  it('recognizes only a 401 from the API', () => {
    expect(isUnauthenticated(new ApiError(401, 'UNAUTHENTICATED', 'x'))).toBe(true);
    expect(isUnauthenticated(new ApiError(403, 'FORBIDDEN', 'x'))).toBe(false);
    expect(isUnauthenticated(new Error('401'))).toBe(false);
  });
});
