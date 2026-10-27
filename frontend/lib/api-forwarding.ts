import { z } from 'zod';

/** Must match the backend's middleware/edge.ts. */
export const EDGE_SECRET_HEADER = 'x-billingsoft-edge-secret';
export const CLIENT_IP_HEADER = 'x-billingsoft-client-ip';

export interface ApiForwardingConfig {
  /** Where the Express API runs. */
  apiOrigin: string;
  /** Shared with the API; proves a request came through this app (BILLINGSOFT_ARCHITECTURE.md §5.2). */
  edgeSecret: string;
}

const configSchema = z.object({
  API_ORIGIN: z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin),
  EDGE_SECRET: z.string().min(32, 'must be at least 32 characters (openssl rand -base64 48)'),
});

/**
 * Reads the forwarding configuration from the environment. No defaults: a missing value in
 * production must stop the app, not silently point the API at localhost. Never echoes values.
 */
export function loadApiForwardingConfig(
  source: Readonly<Record<string, string | undefined>> = process.env,
): ApiForwardingConfig {
  const result = configSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid API forwarding configuration:\n  ${problems.join('\n  ')}`);
  }
  return { apiOrigin: result.data.API_ORIGIN, edgeSecret: result.data.EDGE_SECRET };
}

/**
 * The request to send the API for a browser's `/api/*` request: same path and query on the API's
 * origin, with the edge secret and the browser's IP added. Whatever the browser sent in those two
 * headers is replaced, never passed on — only this app may set them.
 *
 * The browser's IP is the first X-Forwarded-For entry, which Vercel sets itself (it does not pass on
 * a client-supplied value). Without one (local development), the API falls back to the socket's.
 */
export function apiForwardingRequest(
  requestUrl: URL,
  requestHeaders: Headers,
  { apiOrigin, edgeSecret }: ApiForwardingConfig,
): { url: URL; headers: Headers } {
  const url = new URL(`${requestUrl.pathname}${requestUrl.search}`, apiOrigin);
  const headers = new Headers(requestHeaders);
  headers.set(EDGE_SECRET_HEADER, edgeSecret);

  const clientIp = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (clientIp) {
    headers.set(CLIENT_IP_HEADER, clientIp);
  } else {
    headers.delete(CLIENT_IP_HEADER);
  }
  return { url, headers };
}
