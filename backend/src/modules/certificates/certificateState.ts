import type { CertificateState } from '@billingsoft/shared';

/** From how close to its expiry a certificate is reported as `expiring`. */
export const EXPIRY_WARNING_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Where a certificate valid from `validFrom` to `validTo` (both inclusive) stands at `at`. */
export function certificateState(
  { validFrom, validTo }: { validFrom: Date; validTo: Date },
  at: Date,
): CertificateState {
  if (at < validFrom) return 'not_yet_valid';
  if (at > validTo) return 'expired';
  if (validTo.getTime() - at.getTime() <= EXPIRY_WARNING_DAYS * DAY_MS) return 'expiring';
  return 'valid';
}
