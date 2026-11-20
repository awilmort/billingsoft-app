import { describe, expect, it } from 'vitest';
import { signBody, verifySignature } from './signature';

const SECRET = 'whsec_a_long_enough_test_secret';
const body = Buffer.from('{"id":"evt_1","type":"invoice.paid"}');

describe('verifySignature', () => {
  it('accepts the HMAC of the exact bytes under the secret', () => {
    expect(verifySignature(body, signBody(body, SECRET), SECRET)).toBe(true);
  });

  it.each([
    ['another secret', signBody(body, 'another_secret_entirely')],
    ['a changed body', signBody(Buffer.from('{"id":"evt_2"}'), SECRET)],
    ['no signature', undefined],
    ['a signature without its prefix', signBody(body, SECRET).slice('sha256='.length)],
    ['a truncated signature', signBody(body, SECRET).slice(0, -2)],
    ['a signature that is not hex', `sha256=${'z'.repeat(64)}`],
  ])('refuses %s', (_case, header) => {
    expect(verifySignature(body, header, SECRET)).toBe(false);
  });
});
