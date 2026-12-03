import { z } from 'zod';

/**
 * Contracts of the Organization's signing certificate (BILLINGSOFT_ARCHITECTURE.md §4.4). Its
 * private key never leaves the API: these carry only the public certificate's details.
 */

/** Base64 characters of the largest .p12 accepted (48 KiB, far above any real certificate's). */
const MAX_P12_BASE64_LENGTH = 65_536;

/**
 * `POST /api/certificates` and `POST /v1/certificate` — the Organization's signing certificate as a PKCS#12 file (.p12/.pfx,
 * base64) and its password. Becomes the active certificate, superseding the previous one.
 */
export const uploadCertificateRequestSchema = z.object({
  p12: z
    .base64('El archivo del certificado no es válido.')
    .min(1, 'Seleccione el archivo del certificado (.p12 o .pfx).')
    .max(MAX_P12_BASE64_LENGTH, 'El archivo es demasiado grande para ser un certificado.'),
  password: z
    .string()
    .min(1, 'Ingrese la contraseña del certificado.')
    .max(200, 'La contraseña no puede pasar de 200 caracteres.'),
});
export type UploadCertificateRequest = z.infer<typeof uploadCertificateRequestSchema>;

/**
 * Where the active certificate stands today: `valid`; `expiring`, valid but for at most 30 more
 * days; `expired`; or `not_yet_valid`. Only a `valid` or `expiring` certificate can sign.
 */
export const CERTIFICATE_STATES = ['valid', 'expiring', 'expired', 'not_yet_valid'] as const;
export const certificateStateSchema = z.enum(CERTIFICATE_STATES);
export type CertificateState = z.infer<typeof certificateStateSchema>;

/**
 * What the dashboard shows of a signing certificate: who holds it, who issued it, how long it is
 * valid. Not its full subject (a holder's national ID number and address), serial number or
 * thumbprint, which the Organization has no use for.
 */
export const certificateSummarySchema = z.object({
  id: z.string(),
  /** The holder's common name. */
  holder: z.string(),
  /** The issuing authority's common name. */
  issuer: z.string(),
  /** The first characters of the SHA-256 thumbprint, lowercase hex: enough to tell two apart. */
  fingerprint: z.string(),
  validFrom: z.iso.datetime(),
  validTo: z.iso.datetime(),
  uploadedAt: z.iso.datetime(),
  /** Who uploaded it: a user's name, or the name of the API key that did. */
  uploadedBy: z.string(),
  /** When another certificate replaced it (and its private key was deleted). */
  supersededAt: z.iso.datetime().optional(),
});
export type CertificateSummary = z.infer<typeof certificateSummarySchema>;

/** The certificate the Organization signs with, and where it stands today. */
export const activeCertificateSchema = certificateSummarySchema.extend({
  state: certificateStateSchema,
});
export type ActiveCertificate = z.infer<typeof activeCertificateSchema>;

/** `POST /api/certificates` (201). */
export const certificateResponseSchema = z.object({ certificate: activeCertificateSchema });
export type CertificateResponse = z.infer<typeof certificateResponseSchema>;

/** `GET /v1/certificate` — the active certificate, or `null` when there is none. */
export const activeCertificateResponseSchema = z.object({
  certificate: activeCertificateSchema.nullable(),
});
export type ActiveCertificateResponse = z.infer<typeof activeCertificateResponseSchema>;

/** `GET /api/certificates` — the active certificate, if any, and the ones it replaced, newest first. */
export const certificateListResponseSchema = z.object({
  active: activeCertificateSchema.nullable(),
  superseded: z.array(certificateSummarySchema),
});
export type CertificateListResponse = z.infer<typeof certificateListResponseSchema>;

/** How a signing request ended: signed, or why not. */
export const SIGNING_OUTCOMES = [
  'signed',
  'no_active_certificate',
  'certificate_not_yet_valid',
  'certificate_expired',
  /** Something failed along the way (KMS unreachable, undecryptable key): see the error log. */
  'failed',
] as const;
export const signingOutcomeSchema = z.enum(SIGNING_OUTCOMES);
export type SigningOutcome = z.infer<typeof signingOutcomeSchema>;

/**
 * Who asked for a signature: a dashboard `user` (by name), an integration's `apiClient`, or a
 * `system` job (by its name, e.g. `dgii-session`).
 */
export const SIGNING_ACTOR_KINDS = ['user', 'apiClient', 'system'] as const;

/** One request to sign with the Organization's private key (BILLINGSOFT_ARCHITECTURE.md §2.2). */
export const signingEventSummarySchema = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  /** What was signed: an e-NCF, or e.g. "semilla" for a DGII authentication. */
  documentRef: z.string(),
  actor: z.object({ kind: z.enum(SIGNING_ACTOR_KINDS), name: z.string() }),
  outcome: signingOutcomeSchema,
});
export type SigningEventSummary = z.infer<typeof signingEventSummarySchema>;

/** `GET /api/certificates/signing-events?page=` — newest first. */
export const signingEventListResponseSchema = z.object({
  events: z.array(signingEventSummarySchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type SigningEventListResponse = z.infer<typeof signingEventListResponseSchema>;
