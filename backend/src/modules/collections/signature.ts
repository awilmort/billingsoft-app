import { createHmac, timingSafeEqual } from 'node:crypto';

/** The header HandyPay signs each webhook delivery with: `sha256=<hex>`. */
export const SIGNATURE_HEADER = 'x-handypay-signature';

/**
 * Whether `header` is the HMAC-SHA256 of the exact bytes received (`rawBody`) under `secret`, which
 * is how HandyPay signs a delivery. Compared in constant time; a missing, malformed or wrong
 * signature is simply false.
 */
export function verifySignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? '');
  if (!match) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(match[1]!, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** `sha256=<hex>` for `rawBody`: what HandyPay would send (tests and the probe script). */
export const signBody = (rawBody: Buffer | string, secret: string): string =>
  `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
