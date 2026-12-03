import { z } from 'zod';
import { emailSchema } from './auth';
import { localeSchema } from './locales';

/**
 * Contracts of the embeddable certification component (BILLINGSOFT_ARCHITECTURE.md §6.5): software
 * that serves its own customers shows BillingSoft's certificate upload and DGII certification
 * inside its own pages, so those customers never visit BillingSoft. The software's server asks for
 * a session (`POST /v1/certification/sessions`); the browser then shows the page the session's URL
 * names, in an iframe or as a page of its own, which exchanges the session's one-time secret for a
 * short-lived token and talks to BillingSoft directly. The `.p12` and the passwords go from the
 * browser to BillingSoft, never through the software's servers.
 */

/** What the component can show: the digital certificate, and the DGII certification. */
export const EMBED_COMPONENTS = ['certificate', 'certification'] as const;
export const embedComponentSchema = z.enum(EMBED_COMPONENTS);
export type EmbedComponent = z.infer<typeof embedComponentSchema>;

/** Whether `value` is a web origin as browsers write it (`https://app.example.com`), nothing more. */
function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    return (
      url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && local))
    );
  } catch {
    return false;
  }
}

/** An origin: `https://app.example.com` (http only for localhost), with no path or trailing slash. */
export const embedOriginSchema = z
  .string()
  .max(200)
  .refine(isOrigin, 'Indique un origen como https://app.ejemplo.com, sin ruta ni barra final.');

/** What the page may be told to look like: an accent color. It never names a product: it is neutral. */
const accentColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use un color como #1a73e8.');

/** Who is using the component, for the audit trail: the customer itself, or the software's staff. */
export const EMBED_USER_ROLES = ['customer', 'partner_staff'] as const;
export const embedUserSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: emailSchema.optional(),
  role: z.enum(EMBED_USER_ROLES),
});
export type EmbedUser = z.infer<typeof embedUserSchema>;

/**
 * `POST /v1/certification/sessions`. `origin` is the page that frames the component (it alone may
 * frame it, and receives its messages); `returnUrl` is where a component opened as a page of its
 * own sends the person back. One of the two is required.
 */
export const createEmbedSessionRequestSchema = z
  .object({
    origin: embedOriginSchema.optional(),
    returnUrl: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .optional(),
    components: z
      .array(embedComponentSchema)
      .min(1)
      .default([...EMBED_COMPONENTS]),
    locale: localeSchema.default('es'),
    accentColor: accentColorSchema.optional(),
    user: embedUserSchema.optional(),
  })
  .refine((request) => request.origin || request.returnUrl, {
    message: 'Indique origin (si lo mostrará en un iframe) o returnUrl (si abrirá la página).',
    path: ['origin'],
  });
export type CreateEmbedSessionRequest = z.input<typeof createEmbedSessionRequestSchema>;
/** The request once validated: the defaults are filled in. */
export type NewEmbedSession = z.output<typeof createEmbedSessionRequestSchema>;

/** 201. `url` is for the browser, once, until `expiresAt`: do not log or store it. */
export const embedSessionResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type EmbedSessionResponse = z.infer<typeof embedSessionResponseSchema>;

/** The page a session's URL opens, on the dashboard's host: its secret is in the `#` fragment. */
export const EMBED_PAGE_PATH = '/embed/certification';

/** `POST /api/embed/exchange`: the page trades the fragment's secret for its token. */
export const exchangeEmbedSessionRequestSchema = z.object({
  secret: z.string().min(20).max(100),
  origin: embedOriginSchema.optional(),
});
export type ExchangeEmbedSessionRequest = z.infer<typeof exchangeEmbedSessionRequestSchema>;

export const embedTokenResponseSchema = z.object({
  /** Sent as `Authorization: Bearer` to `/api/embed/*`; kept in memory, never in storage. */
  token: z.string(),
  /** The token stops working after a quiet moment (and, in any case, at this time). */
  expiresAt: z.iso.datetime(),
  components: z.array(embedComponentSchema),
  accentColor: accentColorSchema.optional(),
  returnUrl: z.string().optional(),
});
export type EmbedTokenResponse = z.infer<typeof embedTokenResponseSchema>;

/**
 * What the page tells the page that frames it (`window.postMessage`, to the session's `origin`
 * only): `ready` once it has its token, `resize` with the height it needs, `uploaded` when a
 * certificate was accepted, `progress` when the certification changed, and `expired` when its
 * session ended and a new one is needed (`BillingSoft.mount` handles all of them).
 */
export const EMBED_MESSAGE_PREFIX = 'billingsoft:';
export const EMBED_MESSAGES = ['ready', 'resize', 'uploaded', 'progress', 'expired'] as const;
