import { apiErrorBodySchema, meResponseSchema, PERMISSIONS } from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserHeaders, buildTestApp } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { loginToDashboard, sessionCookie, sessionTokenFrom } from '../../../test/session';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';

useTestDatabase();

const EMAIL = 'contadora@example.com';

let app: Express;
let userId: Types.ObjectId;
let orgA: Types.ObjectId;
let orgB: Types.ObjectId;

beforeEach(async () => {
  ({ app } = buildTestApp());
  userId = await createUser(EMAIL);
  orgA = await createOrganization('101000001', 'Alfa SRL');
  orgB = await createOrganization('101000002', 'Beta SRL');
});

const me = async (token: string) =>
  meResponseSchema.parse(
    (await request(app).get('/api/me').set(browserHeaders).set('Cookie', sessionCookie(token)))
      .body,
  );

const select = (token: string, organizationId: unknown) =>
  request(app)
    .post('/api/auth/active-organization')
    .set(browserHeaders)
    .set('Cookie', sessionCookie(token))
    .send({ organizationId });

describe('GET /api/me', () => {
  it('lists the Organizations the user can act for, by name', async () => {
    await addMembership(userId, orgB, await createRole(orgB, 'staff', []));
    await addMembership(userId, orgA, await createRole(orgA, 'staff', []));

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.organizations).toEqual([
      { id: String(orgA), razonSocial: 'Alfa SRL', rnc: '101000001' },
      { id: String(orgB), razonSocial: 'Beta SRL', rnc: '101000002' },
    ]);
    expect(body.activeOrganization).toBeNull();
  });

  it("describes the active Organization with the user's role and resolved permissions", async () => {
    await addMembership(
      userId,
      orgA,
      await createRole(orgA, 'facturador', ['billing.invoices.manage', 'billing.invoices.view']),
    );

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.activeOrganization).toEqual({
      id: String(orgA),
      razonSocial: 'Alfa SRL',
      rnc: '101000001',
      role: { name: 'facturador', isSystem: false },
      isOrgOwner: false,
      permissions: ['billing.invoices.view', 'billing.invoices.manage'],
      defaultTax: 'itbis18',
      pricesIncludeTax: false,
      legalTip: false,
      fees: [],
      isPartner: false,
      apiAccess: true,
    });
  });

  it('says whether the Organization is a partner', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    await Organization.updateOne({ _id: orgA }, { plan: 'partner' });

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.activeOrganization!.isPartner).toBe(true);
  });

  it.each([
    ['essential', false],
    ['pro', true],
    ['max', true],
    ['custom', true],
    ['partner', true],
  ] as const)('reports API access for the %s plan as %s', async (plan, apiAccess) => {
    await Organization.updateOne({ _id: orgA }, { plan });
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.activeOrganization!.apiAccess).toBe(apiAccess);
  });

  it('resolves every permission for the owner', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'staff', []), { isOrgOwner: true });

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.activeOrganization).toMatchObject({
      isOrgOwner: true,
      permissions: [...PERMISSIONS],
    });
  });

  it('leaves out deactivated memberships and Organizations', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'staff', []));
    await addMembership(userId, orgB, await createRole(orgB, 'staff', []));
    const orgC = await createOrganization('101000003');
    await addMembership(userId, orgC, await createRole(orgC, 'staff', []));
    await OrganizationMembership.updateOne({ userId, organizationId: orgB }, { isActive: false });
    await Organization.updateOne({ _id: orgC }, { isActive: false });

    const body = await me(await loginToDashboard(app, EMAIL));

    expect(body.organizations.map((org) => org.id)).toEqual([String(orgA)]);
    expect(body.activeOrganization?.id).toBe(String(orgA));
  });
});

describe('POST /api/auth/active-organization (the org-switcher)', () => {
  beforeEach(async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    await addMembership(userId, orgB, await createRole(orgB, 'staff', ['billing.reports.view']));
  });

  it('switches the session to another of the user’s Organizations, keeping the same session', async () => {
    const token = await loginToDashboard(app, EMAIL);

    const toA = await select(token, String(orgA));
    expect(toA.status).toBe(204);
    expect(sessionTokenFrom(toA)).toBeUndefined();
    expect((await me(token)).activeOrganization).toMatchObject({
      id: String(orgA),
      permissions: [...PERMISSIONS],
    });

    expect((await select(token, String(orgB))).status).toBe(204);
    expect((await me(token)).activeOrganization).toMatchObject({
      id: String(orgB),
      role: { name: 'staff' },
      permissions: ['billing.reports.view'],
    });
  });

  it('answers 404 for an Organization the user has no access to, exactly as for none at all', async () => {
    const token = await loginToDashboard(app, EMAIL);
    const foreign = await createOrganization('101000009');

    const noMembership = await select(token, String(foreign));
    const nonexistent = await select(token, String(new Types.ObjectId()));

    expect(noMembership.status).toBe(404);
    expect(nonexistent.status).toBe(404);
    expect(noMembership.body).toEqual(nonexistent.body);
    expect((await me(token)).activeOrganization).toBeNull();
  });

  it('refuses a revoked membership or a deactivated Organization', async () => {
    const token = await loginToDashboard(app, EMAIL);
    await OrganizationMembership.updateOne({ userId, organizationId: orgA }, { isActive: false });
    await Organization.updateOne({ _id: orgB }, { isActive: false });

    expect((await select(token, String(orgA))).status).toBe(404);
    expect((await select(token, String(orgB))).status).toBe(404);
  });

  it('loses the Organization on the next request once the membership is revoked', async () => {
    const token = await loginToDashboard(app, EMAIL);
    await select(token, String(orgA));

    await OrganizationMembership.updateOne({ userId, organizationId: orgA }, { isActive: false });

    const body = await me(token);
    expect(body.activeOrganization).toBeNull();
    expect(body.organizations.map((org) => org.id)).toEqual([String(orgB)]);
  });

  it('validates the id', async () => {
    const token = await loginToDashboard(app, EMAIL);

    for (const organizationId of ['nope', { $ne: null }, undefined]) {
      const res = await select(token, organizationId);
      expect(res.status).toBe(400);
      expect(apiErrorBodySchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('requires a session', async () => {
    const res = await request(app)
      .post('/api/auth/active-organization')
      .set(browserHeaders)
      .send({ organizationId: String(orgA) });

    expect(res.status).toBe(401);
  });
});
