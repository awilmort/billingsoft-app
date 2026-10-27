import { z } from 'zod';
import { marketingInternalPath } from '@/lib/marketing-routes';

/**
 * The three surfaces this one Next.js app serves, each on its own fixed host
 * (BILLINGSOFT_ARCHITECTURE.md §5.5):
 *
 * - `marketing` — billingsoft.net, the public, indexable site.
 * - `tenant` — app.billingsoft.net, the dashboard Organization users sign in to.
 * - `platform` — admin.billingsoft.net, BillingSoft's own superadmin console.
 *
 * Each surface's pages live under the same-named top-level segment of `app/` (`app/tenant/...`),
 * and `proxy.ts` rewrites every request to the segment of the surface its host belongs to.
 */
export const SURFACES = ['marketing', 'tenant', 'platform'] as const;

export type Surface = (typeof SURFACES)[number];

export type SurfaceOrigins = Readonly<Record<Surface, string>>;

const originSchema = z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin);

const surfaceOriginsSchema = z.object({
  MARKETING_ORIGIN: originSchema,
  APP_ORIGIN: originSchema,
  ADMIN_ORIGIN: originSchema,
});

/**
 * Reads the three surface origins from the environment. There are deliberately no defaults: a
 * missing value in production would silently send one surface's traffic to another, so it fails
 * fast instead, naming every invalid variable.
 */
export function loadSurfaceOrigins(
  source: Readonly<Record<string, string | undefined>> = process.env,
): SurfaceOrigins {
  const result = surfaceOriginsSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid surface origin configuration:\n  ${problems.join('\n  ')}`);
  }
  const { MARKETING_ORIGIN, APP_ORIGIN, ADMIN_ORIGIN } = result.data;
  return { marketing: MARKETING_ORIGIN, tenant: APP_ORIGIN, platform: ADMIN_ORIGIN };
}

/**
 * The surface a request's `host` (hostname plus any port, as in the `Host` header) belongs to.
 * Only the exact app and admin hosts open those surfaces; any other host — the apex domain, but
 * also a Vercel preview URL or anything unrecognized — gets the public marketing site, so an
 * unexpected host can never land on a sign-in surface by accident.
 */
export function resolveSurface(host: string, origins: SurfaceOrigins): Surface {
  const normalizedHost = host.toLowerCase();
  if (normalizedHost === new URL(origins.tenant).host) return 'tenant';
  if (normalizedHost === new URL(origins.platform).host) return 'platform';
  return 'marketing';
}

/**
 * Files every host serves its own version of, never localized: `robots.txt` (only the marketing
 * site may be indexed) and `sitemap.xml` (the marketing site's).
 */
export const PER_HOST_FILES: readonly string[] = ['/robots.txt', '/sitemap.xml'];

/**
 * The internal `app/` path that renders `pathname` for `surface`: `/invoices` on the tenant
 * surface is `app/tenant/invoices`; marketing pages also carry their language
 * (`lib/marketing-routes.ts`). Because every request is prefixed this way, a surface's segment is
 * unreachable from another surface's host (`billingsoft.net/platform` resolves to the nonexistent
 * `/marketing/es/platform`).
 */
export function internalPath(surface: Surface, pathname: string): string {
  if (surface === 'marketing' && !PER_HOST_FILES.includes(pathname)) {
    return marketingInternalPath(pathname);
  }
  return pathname === '/' ? `/${surface}` : `/${surface}${pathname}`;
}
