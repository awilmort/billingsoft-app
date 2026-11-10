import { describe, expect, it } from 'vitest';
import { effectivePermissions, MASTER_PERMISSION, PERMISSIONS } from './permissions';

describe('the permission catalog', () => {
  it('holds the initial permissions, master first', () => {
    expect(PERMISSIONS).toEqual([
      'billing.access',
      'billing.invoices.view',
      'billing.invoices.manage',
      'billing.invoices.void',
      'billing.customers.manage',
      'billing.received.view',
      'billing.received.decide',
      'billing.sequences.manage',
      'billing.certificates.manage',
      'billing.certification.manage',
      'billing.reports.view',
      'billing.contingency.manage',
      'billing.api.manage',
      'billing.settings.manage',
      'billing.subscription.manage',
      'billing.users',
      'billing.roles',
    ]);
    expect(MASTER_PERMISSION).toBe('billing.access');
  });

  it('has no duplicates', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });
});

describe('effectivePermissions', () => {
  it('expands the master permission to the whole catalog', () => {
    expect(effectivePermissions(['billing.access'])).toEqual([...PERMISSIONS]);
  });

  it('keeps specific permissions, in catalog order', () => {
    expect(effectivePermissions(['billing.roles', 'billing.invoices.view'])).toEqual([
      'billing.invoices.view',
      'billing.roles',
    ]);
  });

  it('ignores names the catalog no longer knows', () => {
    expect(effectivePermissions(['billing.retired', 'billing.reports.view'])).toEqual([
      'billing.reports.view',
    ]);
  });

  it('grants nothing for an empty role', () => {
    expect(effectivePermissions([])).toEqual([]);
  });

  it('never treats a look-alike as the master permission', () => {
    expect(effectivePermissions(['billing.access.extra', 'BILLING.ACCESS'])).toEqual([]);
  });
});
