import { describe, expect, it } from 'vitest';
import { commonName, fingerprintOf } from './distinguishedName';

describe('commonName', () => {
  it('keeps the common name and drops the national ID and the address', () => {
    expect(
      commonName(
        'C=DO\nSURNAME=PEREZ\nGIVENNAME=ANA\nSERIALNUMBER=IDCDO-00112345678\nCN=ANA PEREZ\nSTREET=Calle 1, Santo Domingo',
      ),
    ).toBe('ANA PEREZ');
  });

  it('uses the first common name when there are several', () => {
    expect(commonName('CN=First\nCN=Second')).toBe('First');
  });

  it('keeps an equals sign inside the value', () => {
    expect(commonName('CN=A=B')).toBe('A=B');
  });

  it('falls back to the organization, then to the whole name', () => {
    expect(commonName('C=DO\nO=DigiFirma')).toBe('DigiFirma');
    expect(commonName('C=DO')).toBe('C=DO');
  });
});

describe('fingerprintOf', () => {
  it('is the first eight characters of the thumbprint', () => {
    expect(fingerprintOf('abcdef0123456789'.repeat(4))).toBe('abcdef01');
  });
});
