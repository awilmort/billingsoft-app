import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { Organization } from './organization.model';

useTestDatabase();

const valid = {
  razonSocial: 'Empresa Ejemplo SRL',
  rnc: '131234567',
  plan: 'essential' as const,
};

describe('Organization', () => {
  it.each(['131234567', '00112345678'])('accepts the RNC/cédula %s', async (rnc) => {
    await expect(Organization.create({ ...valid, rnc })).resolves.toBeDefined();
  });

  it.each(['12345678', '1234567890', '131-23456-7', 'ABCDEFGHI'])(
    'rejects the malformed RNC %s',
    async (rnc) => {
      await expect(Organization.create({ ...valid, rnc })).rejects.toThrow(/rnc/);
    },
  );

  it('allows one Organization per taxpayer', async () => {
    await Organization.create(valid);
    await expect(Organization.create({ ...valid, razonSocial: 'Otra' })).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('defaults to the testecf DGII environment and active status', async () => {
    const organization = await Organization.create(valid);
    expect(organization.ambiente).toBe('testecf');
    expect(organization.isActive).toBe(true);
  });

  it('bills monthly, with no trial, unless told otherwise', async () => {
    const organization = await Organization.create(valid);
    expect(organization.billingInterval).toBe('monthly');
    expect(organization.trialEndsAt).toBeUndefined();
  });

  it('rejects a plan that is not in the catalog', async () => {
    const organization = new Organization(valid);
    organization.set('plan', 'standard');

    await expect(organization.save()).rejects.toThrow(/plan/);
  });

  it('rejects an unknown DGII environment', async () => {
    const organization = new Organization(valid);
    organization.set('ambiente', 'produccion');

    await expect(organization.save()).rejects.toThrow(/ambiente/);
  });
});
