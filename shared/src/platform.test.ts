import { describe, expect, it } from 'vitest';
import {
  createOrganizationRequestSchema,
  rncSchema,
  updateOrganizationRequestSchema,
} from './platform';

describe('rncSchema', () => {
  it.each(['101000001', '00112345678', ' 101000001 '])('accepts %j', (rnc) => {
    expect(rncSchema.safeParse(rnc).success).toBe(true);
  });

  it.each(['10100000', '1010000012', '101-00000-1', 'abcdefghi', ''])('rejects %j', (rnc) => {
    expect(rncSchema.safeParse(rnc).success).toBe(false);
  });
});

describe('createOrganizationRequestSchema', () => {
  const valid = {
    razonSocial: ' Hotel Ejemplo SRL ',
    rnc: '101000001',
    plan: 'standard',
    address: ' Av. Winston Churchill 1099, Santo Domingo ',
    admin: { name: 'Ana', email: 'Ana@Example.com' },
  };

  it('normalizes the input and defaults to the test DGII environment', () => {
    expect(createOrganizationRequestSchema.parse(valid)).toEqual({
      razonSocial: 'Hotel Ejemplo SRL',
      rnc: '101000001',
      plan: 'standard',
      address: 'Av. Winston Churchill 1099, Santo Domingo',
      ambiente: 'testecf',
      admin: { name: 'Ana', email: 'ana@example.com' },
    });
  });

  it.each([
    ['the first admin', { admin: undefined }],
    ['the address DGII requires of an issuer', { address: '' }],
    ['a razón social DGII can take (at most 150 characters)', { razonSocial: 'x'.repeat(151) }],
  ])('requires %s', (_case, change) => {
    expect(createOrganizationRequestSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('never accepts an organizationId (tenancy is never taken from a body)', () => {
    const parsed = createOrganizationRequestSchema.parse({ ...valid, organizationId: 'x' });
    expect(parsed).not.toHaveProperty('organizationId');
  });
});

describe('updateOrganizationRequestSchema', () => {
  it('accepts any subset of the editable fields', () => {
    expect(updateOrganizationRequestSchema.parse({ isActive: false })).toEqual({ isActive: false });
    expect(updateOrganizationRequestSchema.parse({ plan: 'pro', ambiente: 'certecf' })).toEqual({
      plan: 'pro',
      ambiente: 'certecf',
    });
  });

  it('refuses an empty update', () => {
    expect(updateOrganizationRequestSchema.safeParse({}).success).toBe(false);
  });

  it('refuses to change the RNC or anything else not editable', () => {
    expect(updateOrganizationRequestSchema.safeParse({ rnc: '101000002' }).success).toBe(false);
    expect(
      updateOrganizationRequestSchema.safeParse({ onboardingStatus: 'complete' }).success,
    ).toBe(false);
  });
});
