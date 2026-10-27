import { permissionCatalogResponseSchema, PERMISSIONS } from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders, buildTestApp } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { loginToDashboard, sessionCookie } from '../../../test/session';

useTestDatabase();

const EMAIL = 'contadora@example.com';

let app: Express;
let userId: Types.ObjectId;

beforeEach(async () => {
  ({ app } = buildTestApp());
  userId = await createUser(EMAIL);
});

const catalog = (token?: string) => {
  const req = request(app).get('/api/permissions').set(browserHeaders);
  return token ? req.set('Cookie', sessionCookie(token)) : req;
};

describe('GET /api/permissions', () => {
  it('returns the full current catalog to a user who manages roles', async () => {
    const org = await createOrganization('101000001');
    await addMembership(userId, org, await createRole(org, 'admin', ['billing.roles']));

    const res = await catalog(await loginToDashboard(app, EMAIL));

    expect(res.status).toBe(200);
    expect(permissionCatalogResponseSchema.parse(res.body)).toEqual({
      permissions: [...PERMISSIONS],
    });
  });

  it('is refused to a user whose role does not manage roles', async () => {
    const org = await createOrganization('101000001');
    await addMembership(userId, org, await createRole(org, 'staff', ['billing.invoices.view']));

    expect((await catalog(await loginToDashboard(app, EMAIL))).status).toBe(403);
  });

  it('follows the role of the Organization the user switches to', async () => {
    const orgA = await createOrganization('101000001');
    const orgB = await createOrganization('101000002');
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    await addMembership(userId, orgB, await createRole(orgB, 'staff', ['billing.reports.view']));
    const token = await loginToDashboard(app, EMAIL);
    const select = (organizationId: Types.ObjectId) =>
      request(app)
        .post('/api/auth/active-organization')
        .set(browserHeaders)
        .set('Cookie', sessionCookie(token))
        .send({ organizationId: String(organizationId) });

    await select(orgA);
    expect((await catalog(token)).status).toBe(200);
    await select(orgB);
    expect((await catalog(token)).status).toBe(403);
  });

  it('needs an active Organization and a session', async () => {
    const orgA = await createOrganization('101000001');
    const orgB = await createOrganization('101000002');
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    await addMembership(userId, orgB, await createRole(orgB, 'admin', ['billing.access']));

    expect((await catalog(await loginToDashboard(app, EMAIL))).status).toBe(403);
    expect((await catalog()).status).toBe(401);
  });
});
