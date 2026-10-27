import { vi } from 'vitest';

export interface StubResponse {
  status: number;
  body?: unknown;
}

/**
 * Stands in for the API: answers `"<METHOD> <url>"` (or just `"<url>"`, any method) with its
 * response, 404 otherwise. A function value is called on each request, so a route can answer
 * differently over time.
 */
export function stubApi(routes: Record<string, StubResponse | (() => StubResponse)>) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const route = routes[`${init?.method ?? 'GET'} ${url}`] ?? routes[url] ?? { status: 404 };
    const { status, body } = typeof route === 'function' ? route() : route;
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), { status }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The JSON body of the `index`-th request the stub received. */
export function sentBody(fetchMock: ReturnType<typeof stubApi>, index = 0): unknown {
  return JSON.parse((fetchMock.mock.calls[index]![1] as RequestInit).body as string);
}

/** The `"<METHOD> <url>"` of every request the stub received, in order. */
export function requestsMade(fetchMock: ReturnType<typeof stubApi>): string[] {
  return fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);
}

export const UNAUTHENTICATED: StubResponse = {
  status: 401,
  body: { error: { code: 'UNAUTHENTICATED', message: 'Inicie sesión para continuar.' } },
};
