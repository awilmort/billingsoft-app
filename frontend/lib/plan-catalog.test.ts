import { planCatalog, type PlansResponse } from '@billingsoft/shared';
import { describe, expect, it, vi } from 'vitest';
import { fetchPlanCatalog, PLAN_CATALOG_REVALIDATE_SECONDS } from './plan-catalog';

const config = () => ({ apiOrigin: 'https://api.billingsoft.test', edgeSecret: 'x'.repeat(40) });

const edited: PlansResponse = planCatalog({
  essential: 500,
  pro: 1000,
  max: 2000,
  business: 5000,
  scale: 12_500,
  partner: 2500,
});

const answer = (body: unknown, status = 200) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe('fetchPlanCatalog', () => {
  it('reads the published catalog from the API, with the edge secret', async () => {
    const fetchFn = answer(edited);

    expect(await fetchPlanCatalog(fetchFn, config)).toEqual(edited);

    const [url, init] = fetchFn.mock.calls[0] as [URL, RequestInit & { next?: unknown }];
    expect(String(url)).toBe('https://api.billingsoft.test/api/public/plans');
    expect(init.headers).toEqual({ 'x-billingsoft-edge-secret': 'x'.repeat(40) });
  });

  it('lets the server keep what it read for a minute, not for ever', async () => {
    const fetchFn = answer(edited);

    await fetchPlanCatalog(fetchFn, config);

    const init = fetchFn.mock.calls[0]![1] as { next: { revalidate: number } };
    expect(init.next.revalidate).toBe(PLAN_CATALOG_REVALIDATE_SECONDS);
    expect(PLAN_CATALOG_REVALIDATE_SECONDS).toBe(60);
  });

  it.each([
    ['the API is down', () => vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))],
    ['it answers an error', () => answer({ error: 'x' }, 503)],
    ['it answers something that is not the catalog', () => answer({ plans: 'many' })],
    [
      'it answers what is not JSON',
      () => vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })),
    ],
  ])('shows the prices the list starts from when %s', async (_case, make) => {
    expect(await fetchPlanCatalog(make(), config)).toEqual(planCatalog());
  });

  it('shows them too when the API’s address is not configured, rather than failing the page', async () => {
    const fetchFn = vi.fn();

    const catalog = await fetchPlanCatalog(fetchFn, () => {
      throw new Error('Invalid API forwarding configuration');
    });

    expect(catalog).toEqual(planCatalog());
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
