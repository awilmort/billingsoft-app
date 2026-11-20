import { z } from 'zod';
import { emailSchema } from './auth';
import { localeSchema } from './locales';
import { turnstileTokenSchema } from './turnstile';

/** Optional free text: absent and blank both mean "not given". */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || undefined);

/**
 * `POST /api/contact` — a demo or information request from the marketing site. 204. Creates no
 * account (Locked-in Decision #8): BillingSoft is notified and follows up.
 */
export const contactRequestSchema = z.object({
  name: z.string().trim().min(1, 'Ingrese su nombre.').max(120),
  email: emailSchema,
  company: optionalText(200),
  phone: optionalText(40),
  message: z
    .string()
    .trim()
    .min(10, 'Cuéntenos un poco más (al menos 10 caracteres).')
    .max(5000, 'El mensaje no puede pasar de 5000 caracteres.'),
  /** The language the visitor wrote in, so the reply can match it. */
  locale: localeSchema,
  turnstileToken: turnstileTokenSchema,
});
export type ContactRequest = z.input<typeof contactRequestSchema>;
export type ParsedContactRequest = z.output<typeof contactRequestSchema>;
