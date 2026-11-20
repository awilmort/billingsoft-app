import { describe, expect, it } from 'vitest';
import { canonicalEmail, isDisposableEmail } from './emailAddress';

describe('canonicalEmail', () => {
  it('makes every Gmail alias of one mailbox the same address', () => {
    const aliases = [
      'example@gmail.com',
      'Example@Gmail.com',
      'example+alias@gmail.com',
      'ex.am.ple@gmail.com',
      'e.x.a.m.p.l.e+x.y@gmail.com',
      'example@googlemail.com',
    ];
    expect(new Set(aliases.map(canonicalEmail))).toEqual(new Set(['example@gmail.com']));
  });

  it('strips the +tag, but keeps the dots, at providers that only ignore the tag', () => {
    expect(canonicalEmail('ana.perez+facturas@outlook.com')).toBe('ana.perez@outlook.com');
    expect(canonicalEmail('ana.perez+x@icloud.com')).toBe('ana.perez@icloud.com');
    expect(canonicalEmail('ana.perez@outlook.com')).not.toBe(
      canonicalEmail('anaperez@outlook.com'),
    );
  });

  it('compares any other domain as typed: dots and tags may be real there', () => {
    expect(canonicalEmail('Ana.Perez+x@empresa.com.do')).toBe('ana.perez+x@empresa.com.do');
    expect(canonicalEmail('ana.perez@empresa.com.do')).not.toBe(
      canonicalEmail('anaperez@empresa.com.do'),
    );
  });

  it('leaves something that is not an address alone', () => {
    expect(canonicalEmail('not-an-address')).toBe('not-an-address');
  });
});

describe('isDisposableEmail', () => {
  it('recognizes throwaway-inbox services and their subdomains', () => {
    expect(isDisposableEmail('x@mailinator.com')).toBe(true);
    expect(isDisposableEmail('x@Yopmail.com')).toBe(true);
    expect(isDisposableEmail('x@team.mailinator.com')).toBe(true);
  });

  it('accepts ordinary providers and company domains', () => {
    expect(isDisposableEmail('x@gmail.com')).toBe(false);
    expect(isDisposableEmail('x@empresa.com.do')).toBe(false);
    expect(isDisposableEmail('x@notmailinator.com')).toBe(false);
  });
});
