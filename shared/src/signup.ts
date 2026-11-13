import { z } from 'zod';
import { emailSchema } from './auth';
import { addressSchema, razonSocialSchema, rncSchema } from './platform';
import { billingIntervalSchema, offeredPlanIdSchema } from './plans';

/**
 * `POST /api/signup` — a business starting its free trial from the marketing site (Locked-in
 * Decision #8, revised 2026-11-09: self-service sign-up with a trial). Provisions the Organization
 * with the plan it chose, in the DGII test environment, and emails its administrator the link to
 * choose a password. No payment method is asked; the trial ends after `TRIAL_DAYS` days.
 */
export const signupRequestSchema = z.object({
  razonSocial: razonSocialSchema,
  rnc: rncSchema,
  address: addressSchema,
  plan: offeredPlanIdSchema,
  billingInterval: billingIntervalSchema,
  admin: z.object({
    name: z.string().trim().min(1, 'Ingrese su nombre.').max(120),
    email: emailSchema,
  }),
});
export type SignupRequest = z.input<typeof signupRequestSchema>;
export type ParsedSignupRequest = z.output<typeof signupRequestSchema>;

/** 201. The address the administrator's link to choose a password was sent to. */
export const signupResponseSchema = z.object({ email: z.string() });
export type SignupResponse = z.infer<typeof signupResponseSchema>;
