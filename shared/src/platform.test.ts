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
    plan: 'essential',
    address: ' Av. Winston Churchill 1099, Santo Domingo ',
    admin: { name: 'Ana', email: 'Ana@Example.com' },
  };

  it('normalizes the input and defaults to the test DGII environment', () => {
    expect(createOrganizationRequestSchema.parse(valid)).toEqual({
      razonSocial: 'Hotel Ejemplo SRL',
      rnc: '101000001',
      plan: 'essential',
      billingInterval: 'monthly',
      address: 'Av. Winston Churchill 1099, Santo Domingo',
      ambiente: 'testecf',
      admin: { name: 'Ana', email: 'ana@example.com' },
    });
  });

  it.each(['standard', '', 'PRO'])('refuses %j as a plan: only the catalog’s', (plan) => {
    expect(createOrganizationRequestSchema.safeParse({ ...valid, plan }).success).toBe(false);
  });

  it('takes a custom plan and an annual interval', () => {
    const parsed = createOrganizationRequestSchema.parse({
      ...valid,
      plan: 'custom',
      billingInterval: 'annual',
    });
    expect([parsed.plan, parsed.billingInterval]).toEqual(['custom', 'annual']);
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

  it('can end a trial, which marks the Organization subscribed', () => {
    expect(updateOrganizationRequestSchema.parse({ trialEndsAt: null })).toEqual({
      trialEndsAt: null,
    });
  });

  it('grants a discount, in percent or pesos, and takes it away with null', () => {
    expect(
      updateOrganizationRequestSchema.parse({ discount: { kind: 'percent', value: 15 } }),
    ).toEqual({ discount: { kind: 'percent', value: 15 } });
    expect(
      updateOrganizationRequestSchema.parse({ discount: { kind: 'amount', value: 100 } }),
    ).toEqual({ discount: { kind: 'amount', value: 100 } });
    expect(updateOrganizationRequestSchema.parse({ discount: null })).toEqual({ discount: null });
  });

  it('refuses a discount that is not one', () => {
    expect(
      updateOrganizationRequestSchema.safeParse({ discount: { kind: 'percent', value: 101 } })
        .success,
    ).toBe(false);
    expect(
      updateOrganizationRequestSchema.safeParse({ discount: { kind: 'amount', value: -1 } })
        .success,
    ).toBe(false);
    expect(updateOrganizationRequestSchema.safeParse({ discount: 20 }).success).toBe(false);
  });

  it('refuses an empty update', () => {
    expect(updateOrganizationRequestSchema.safeParse({}).success).toBe(false);
  });

  it('accepts a new RNC, a company’s or a cédula, and refuses one that is neither', () => {
    expect(updateOrganizationRequestSchema.parse({ rnc: '101000002' })).toEqual({
      rnc: '101000002',
    });
    expect(updateOrganizationRequestSchema.parse({ rnc: '00112345678' })).toEqual({
      rnc: '00112345678',
    });
    expect(updateOrganizationRequestSchema.safeParse({ rnc: '1010' }).success).toBe(false);
  });

  it('refuses a new RNC sent with an ambiente, which the change itself sets', () => {
    expect(
      updateOrganizationRequestSchema.safeParse({ rnc: '101000002', ambiente: 'ecf' }).success,
    ).toBe(false);
    expect(
      updateOrganizationRequestSchema.safeParse({ rnc: '101000002', razonSocial: 'Nueva SRL' })
        .success,
    ).toBe(true);
  });

  it('refuses anything else not editable', () => {
    expect(
      updateOrganizationRequestSchema.safeParse({ onboardingStatus: 'complete' }).success,
    ).toBe(false);
  });
});
