import { planCatalog, plansResponseSchema } from '@billingsoft/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHeaders, browserHeaders, buildTestApp, marketingHeaders } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { setPlanPrice } from './planPrices';

useTestDatabase();

let app: ReturnType<typeof buildTestApp>['app'];

beforeEach(() => {
  ({ app } = buildTestApp());
});

describe('GET /api/public/plans', () => {
  it('publishes the plans and their prices to any site, with no session', async () => {
    for (const headers of [browserHeaders, adminHeaders, marketingHeaders]) {
      const res = await request(app).get('/api/public/plans').set(headers);

      expect(res.status).toBe(200);
      expect(plansResponseSchema.parse(res.body)).toEqual(planCatalog());
    }
  });

  it('follows the price list: an edit shows in what it publishes', async () => {
    await setPlanPrice('pro', 1000, 'ops@billingsoft.net', new Date());

    const res = await request(app).get('/api/public/plans').set(browserHeaders);

    const catalog = plansResponseSchema.parse(res.body);
    expect(catalog.plans.find((plan) => plan.id === 'pro')!.price.monthly).toBe(1000);
    expect(catalog.plans.find((plan) => plan.id === 'pro')!.partnerPrice.monthly).toBe(700);
  });

  it('may be kept for a minute, and no longer: a change shows soon', async () => {
    const res = await request(app).get('/api/public/plans').set(browserHeaders);

    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });

  it('is only for what comes through the sites: without the edge secret it is refused', async () => {
    const res = await request(app).get('/api/public/plans');

    expect(res.status).toBe(403);
  });
});
