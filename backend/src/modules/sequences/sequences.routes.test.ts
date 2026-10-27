import {
  apiErrorBodySchema,
  sequenceListResponseSchema,
  sequenceResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestClock } from '../../../test/app';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createOrganization } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Sequence } from './sequence.model';

useTestDatabase();

let app: Express;
let clock: TestClock;
let organizationId: Types.ObjectId;
let user: DashboardUser;

beforeEach(async () => {
  ({ app, clock } = buildTestApp());
  organizationId = await createOrganization('131000001');
  user = await dashboardUser(app, organizationId, ['billing.sequences.manage']);
});

const RANGE_31 = { documentType: '31', rangeStart: 1, rangeEnd: 100, expiresOn: '2027-12-31' };

describe('/api/sequences', () => {
  it('records a range DGII authorized, and lists the ranges by type', async () => {
    await user.post('/sequences', { documentType: '32', rangeStart: '1', rangeEnd: '500' });

    const res = await user.post('/sequences', RANGE_31);

    expect(res.status).toBe(201);
    expect(sequenceResponseSchema.parse(res.body).sequence).toEqual({
      id: expect.any(String) as string,
      ...RANGE_31,
      next: 1,
      remaining: 100,
      usable: true,
    });
    const { sequences } = sequenceListResponseSchema.parse((await user.get('/sequences')).body);
    expect(sequences.map((s) => [s.documentType, s.rangeEnd, s.expiresOn])).toEqual([
      ['31', 100, '2027-12-31'],
      ['32', 500, undefined],
    ]);
  });

  it.each([
    ['a type 31 range without its expiry', { ...RANGE_31, expiresOn: '' }, 'vencen'],
    ['a type 34 range with an expiry', { ...RANGE_31, documentType: '34' }, 'no vencen'],
  ])('refuses %s, saying why', async (_case, body, reason) => {
    const res = await user.post('/sequences', body);

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields!.expiresOn).toContain(reason);
  });

  it('refuses a range overlapping one already recorded', async () => {
    await user.post('/sequences', RANGE_31);

    const res = await user.post('/sequences', { ...RANGE_31, rangeStart: 100, rangeEnd: 200 });

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('rangeStart');
  });

  it('says what a range has left and whether it can number documents', async () => {
    await user.post('/sequences', { ...RANGE_31, rangeEnd: 10, expiresOn: '2026-10-06' });
    await runWithTenant(organizationId, () => Sequence.updateOne({}, { $set: { next: 4 } }));

    const before = sequenceListResponseSchema.parse((await user.get('/sequences')).body);
    clock.advance(24 * 60 * 60 * 1000);
    const after = sequenceListResponseSchema.parse((await user.get('/sequences')).body);

    expect(before.sequences[0]).toMatchObject({ next: 4, remaining: 7, usable: true });
    expect(after.sequences[0]).toMatchObject({ remaining: 7, usable: false });
  });

  it('is closed to a role without billing.sequences.manage', async () => {
    const issuer = await dashboardUser(app, organizationId, ['billing.invoices.manage']);

    expect((await issuer.get('/sequences')).status).toBe(403);
    expect((await issuer.post('/sequences', RANGE_31)).status).toBe(403);
  });

  it('never shows another Organization’s ranges', async () => {
    await user.post('/sequences', RANGE_31);
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.sequences.manage',
    ]);

    expect(sequenceListResponseSchema.parse((await other.get('/sequences')).body)).toEqual({
      sequences: [],
    });
    // The same numbers are free there: ranges are per Organization.
    expect((await other.post('/sequences', RANGE_31)).status).toBe(201);
  });
});
