import { planCatalog, plansResponseSchema, type PlansResponse } from '@billingsoft/shared';
import { EDGE_SECRET_HEADER, loadApiForwardingConfig } from '@/lib/api-forwarding';

/** How long the pricing page keeps the prices it read before reading them again. */
export const PLAN_CATALOG_REVALIDATE_SECONDS = 60;

/**
 * The plans and their prices as BillingSoft publishes them now (`GET /api/public/plans`), for the
 * pages the server renders. An operator edits the prices, so the site reads them rather than
 * writing them down; the read is kept for `PLAN_CATALOG_REVALIDATE_SECONDS`. When the API cannot be
 * reached, or answers something else, the page shows the prices the list starts from: a pricing page
 * that is down is worse than one a minute late.
 */
export async function fetchPlanCatalog(
  fetchFn: typeof fetch = fetch,
  config: () => ReturnType<typeof loadApiForwardingConfig> = loadApiForwardingConfig,
): Promise<PlansResponse> {
  try {
    const { apiOrigin, edgeSecret } = config();
    const res = await fetchFn(new URL('/api/public/plans', apiOrigin), {
      headers: { [EDGE_SECRET_HEADER]: edgeSecret },
      next: { revalidate: PLAN_CATALOG_REVALIDATE_SECONDS },
    });
    if (!res.ok) throw new Error(`The API answered ${res.status}`);
    return plansResponseSchema.parse(await res.json());
  } catch {
    return planCatalog();
  }
}
