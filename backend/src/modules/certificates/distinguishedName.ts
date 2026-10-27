/**
 * The part of a distinguished name that names its owner, for showing to people. Node writes a
 * name one `KEY=value` attribute per line. The rest of a holder's name (national ID number,
 * address) is personal data the Organization has no use for on screen.
 */
export function commonName(distinguishedName: string): string {
  const attributes = new Map<string, string>();
  for (const line of distinguishedName.split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0 && !attributes.has(line.slice(0, separator))) {
      attributes.set(line.slice(0, separator), line.slice(separator + 1));
    }
  }
  return attributes.get('CN') ?? attributes.get('O') ?? distinguishedName;
}

/** How many hex characters of the SHA-256 thumbprint identify a certificate to a person. */
const FINGERPRINT_LENGTH = 8;

export const fingerprintOf = (thumbprintSha256: string): string =>
  thumbprintSha256.slice(0, FINGERPRINT_LENGTH);
