import { z } from 'zod';

/**
 * The proof from Cloudflare Turnstile that a person, not a script, filled in a public form. Optional
 * in the contract: the API enforces it wherever it has Turnstile configured (always in production),
 * and a form shows the widget only when the site has a key for it.
 */
export const turnstileTokenSchema = z.string().max(2048).optional();
