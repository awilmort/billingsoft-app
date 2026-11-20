import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { Organization } from '../organizations/organization.model';
import { BillingCharge } from './billingCharge.model';
import { findLegacyCustomers } from './legacyCustomers';

useTestDatabase();

const NOW = new Date('2026-11-20T12:00:00Z');
let n = 0;
const organization = (extra: Record<string, unknown> = {}) =>
  Organization.create({
    razonSocial: `Empresa ${++n}`,
    rnc: `1310003${String(n).padStart(2, '0')}`,
    plan: 'pro',
    address: 'Calle 1',
    email: `e${n}@example.com`,
    ...extra,
  });

/** What an older version recorded: a monthly charge, with no more than the fields that matter here. */
const billedMonthly = (organizationId: unknown, status = 'paid') =>
  BillingCharge.collection.insertOne({
    number: `COB-T${++n}`,
    organizationId,
    kind: 'monthly',
    status,
  });

describe('the Organizations card billing would take over', () => {
  let issuerId: string;
  beforeEach(async () => {
    issuerId = String((await organization({ plan: 'partner' }))._id);
  });

  it('separates the ones billed monthly, the ones on a trial and the ones nobody billed', async () => {
    const paying = await organization();
    await billedMonthly(paying._id);
    const trial = await organization({ trialEndsAt: new Date('2026-12-01T12:00:00Z') });
    const unbilled = await organization();

    const found = await findLegacyCustomers(issuerId, NOW);

    expect(found.paying.map((row) => row.id)).toEqual([String(paying._id)]);
    expect(found.trial.map((row) => row.id)).toEqual([String(trial._id)]);
    expect(found.unbilled.map((row) => row.id)).toEqual([String(unbilled._id)]);
  });

  it('leaves out what card billing does not take: BillingSoft itself, partners and their customers, ones billed by hand, ones that already pay by card', async () => {
    const partner = await organization({ plan: 'partner' });
    const partnerCustomer = await organization({ partnerId: partner._id });
    const manual = await organization({ billing: { manual: true } });
    const paidByCard = await organization({
      term: {
        anchorAt: NOW,
        periodMonths: 1,
        periods: 1,
        paidThrough: new Date('2026-12-20T04:00:00Z'),
      },
    });
    for (const org of [partnerCustomer, manual, paidByCard]) await billedMonthly(org._id);

    const found = await findLegacyCustomers(issuerId, NOW);

    expect([...found.paying, ...found.trial, ...found.unbilled]).toHaveLength(0);
  });

  it('does not count a voided charge as having been billed, and an ended trial is not a running one', async () => {
    const voided = await organization();
    await billedMonthly(voided._id, 'void');
    const ended = await organization({ trialEndsAt: new Date('2026-10-01T12:00:00Z') });

    const found = await findLegacyCustomers(issuerId, NOW);

    expect(found.paying).toHaveLength(0);
    expect(found.unbilled.map((row) => row.id).sort()).toEqual(
      [String(voided._id), String(ended._id)].sort(),
    );
  });
});
