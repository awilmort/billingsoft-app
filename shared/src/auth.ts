import { z } from 'zod';
import { LINE_TAXES } from './ecf';
import { adjustmentSchema } from './documents';
import { objectIdSchema } from './ids';
import { permissionSchema } from './permissions';
import { turnstileTokenSchema } from './turnstile';

/**
 * Password policy: long rather than complex (NIST SP 800-63B). Capped so a huge input cannot make
 * the server spend unbounded time hashing it.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** Normalized first, then validated: a pasted address with stray spaces is still accepted. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Ingrese un correo válido.').max(254));

export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`)
  .max(PASSWORD_MAX_LENGTH, `La contraseña no puede pasar de ${PASSWORD_MAX_LENGTH} caracteres.`);

/** An existing password is only length-capped: policies change, old passwords must still work. */
export const currentPasswordSchema = z
  .string()
  .min(1, 'Ingrese su contraseña.')
  .max(PASSWORD_MAX_LENGTH);

/** A single-use token from an emailed link (password reset, email verification). */
export const emailedTokenSchema = z.string().min(1).max(200);

/** A 6-digit code from an authenticator app (TOTP, RFC 6238). */
export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Ingrese el código de 6 dígitos de su aplicación de autenticación.');

/**
 * `POST /api/auth/login` and `POST /api/platform/auth/login` — 204 with the session cookie on
 * success. `totpCode` only matters for an account that turned on two-step verification: without it,
 * a right password is answered 401 `TOTP_REQUIRED`, and the form asks for the code.
 */
export const loginRequestSchema = z.object({
  email: emailSchema,
  password: currentPasswordSchema,
  totpCode: totpCodeSchema.optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** `PUT /api/me/password` — ends every other session of the user. */
export const changePasswordRequestSchema = z.object({
  currentPassword: currentPasswordSchema,
  newPassword: newPasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

/** `POST /api/auth/password-reset` — always 204, whether or not the address has an account. */
export const passwordResetRequestSchema = z.object({
  email: emailSchema,
  turnstileToken: turnstileTokenSchema,
});
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

/**
 * Sets a password from an emailed link: `POST /api/auth/password-reset/confirm` (ends every
 * session) and `POST /api/auth/account-setup/confirm` (a provisioned user's first password).
 */
export const setPasswordFromLinkSchema = z.object({
  token: emailedTokenSchema,
  newPassword: newPasswordSchema,
});
export type SetPasswordFromLink = z.infer<typeof setPasswordFromLinkSchema>;

/** `POST /api/auth/email-verification/confirm`. */
export const emailVerificationConfirmSchema = z.object({ token: emailedTokenSchema });
export type EmailVerificationConfirm = z.infer<typeof emailVerificationConfirmSchema>;

/** An Organization as its users see it: enough to name it and tell it apart. */
export const organizationRefSchema = z.object({
  id: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
});
export type OrganizationRef = z.infer<typeof organizationRefSchema>;

/**
 * `GET /api/me` — the signed-in user, every Organization they can act for (the org-switcher's
 * list), and the one the session currently acts for with what they may do there. The permission
 * list is already resolved (org owner and master permission included), so the frontend only ever
 * asks whether it contains a name.
 */
export const meResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    emailVerified: z.boolean(),
    /** Whether the user turned on two-step verification (an authenticator app). */
    totpEnabled: z.boolean(),
  }),
  organizations: z.array(organizationRefSchema),
  /** Null until the user picks one (they belong to several), or once it is no longer available. */
  activeOrganization: organizationRefSchema
    .extend({
      /** Null if the membership's role no longer exists. */
      role: z.object({ name: z.string(), isSystem: z.boolean() }).nullable(),
      isOrgOwner: z.boolean(),
      permissions: z.array(permissionSchema),
      /** The tax a new document line starts with (Settings). */
      defaultTax: z.enum(LINE_TAXES),
      /** What a new invoice starts with, and its named fees (Settings). */
      pricesIncludeTax: z.boolean(),
      legalTip: z.boolean(),
      fees: z.array(adjustmentSchema),
      /** It is a partner: it provisions Organizations for its own customers (the Organizaciones page). */
      isPartner: z.boolean(),
      /** Whether its plan includes API access (keys and webhook); the dashboard hides them if not. */
      apiAccess: z.boolean(),
    })
    .nullable(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** `POST /api/auth/active-organization` — the org-switcher. 204; refetch `/api/me` afterwards. */
export const selectOrganizationRequestSchema = z.object({ organizationId: objectIdSchema });
export type SelectOrganizationRequest = z.infer<typeof selectOrganizationRequestSchema>;

/**
 * Two-step verification, optional for every user and operator: `POST …/me/totp` starts enrolling
 * and answers the new secret (to scan or type into an authenticator app); nothing changes until
 * `POST …/me/totp/confirm` proves the app produces its codes.
 */
export const totpSetupResponseSchema = z.object({
  /** Base32, for typing into the app. */
  secret: z.string(),
  /** `otpauth://` URI, for a QR code. */
  uri: z.string(),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponseSchema>;

/** `POST …/me/totp/confirm` — turns two-step verification on. 204. */
export const totpConfirmRequestSchema = z.object({ code: totpCodeSchema });
export type TotpConfirmRequest = z.infer<typeof totpConfirmRequestSchema>;

/** `POST …/me/totp/disable` — turns it off; the current password proves it is the owner. 204. */
export const totpDisableRequestSchema = z.object({ password: currentPasswordSchema });
export type TotpDisableRequest = z.infer<typeof totpDisableRequestSchema>;
