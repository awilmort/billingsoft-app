import { apiErrorBodySchema, PERMISSIONS, type Permission } from '@billingsoft/shared';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { errorHandler } from '../../middleware/errorHandler';
import { loadSession, requireAuth } from '../../middleware/session';
import { tenantFromSession } from '../../tenancy/organizationResolution';
import { runWithTenant } from '../../tenancy/tenantContext';
import { OrganizationMembership } from '../memberships/membership.model';
import { createUserSession, SESSION_COOKIE } from '../sessions/session.service';
import { membershipPermissions, requirePermission } from './permissions';
import { Role } from './role.model';

useTestDatabase();

describe('membershipPermissions', () => {
  it("grants the Organization's owner everything, whatever the role", () => {
    expect(membershipPermissions({ isOrgOwner: true }, { permissions: [] })).toEqual([
      ...PERMISSIONS,
    ]);
    expect(membershipPermissions({ isOrgOwner: true }, null)).toEqual([...PERMISSIONS]);
  });

  it('grants everything for the master permission', () => {
    expect(
      membershipPermissions({ isOrgOwner: false }, { permissions: ['billing.access'] }),
    ).toEqual([...PERMISSIONS]);
  });

  it("grants exactly the role's known permissions otherwise", () => {
    expect(
      membershipPermissions(
        { isOrgOwner: false },
        { permissions: ['billing.reports.view', 'billing.retired'] },
      ),
    ).toEqual(['billing.reports.view']);
  });

  it('grants nothing when the role is gone', () => {
    expect(membershipPermissions({ isOrgOwner: false }, null)).toEqual([]);
  });
});

/**
 * The dashboard chain a tenant endpoint sits behind — session, tenant resolution, permission — on
 * stand-in endpoints: the real certificate endpoints arrive in plan 2.1.
 */
const clock = new TestClock();
const app = express();
app.use(cookieParser(), loadSession('tenant', clock.now), requireAuth, tenantFromSession);
app.post('/certificates', requirePermission('billing.certificates.manage'), (_req, res) => {
  res.status(204).end();
});
app.get(
  '/customers',
  requirePermission('billing.customers.manage', 'billing.invoices.manage'),
  (_req, res) => {
    res.status(204).end();
  },
);
app.get(
  '/check/:permission',
  (req, res, next) => requirePermission(req.params.permission as Permission)(req, res, next),
  (_req, res) => {
    res.status(204).end();
  },
);
app.use(errorHandler(pino({ level: 'silent' })));

let userId: Types.ObjectId;
let orgA: Types.ObjectId;
let orgB: Types.ObjectId;

beforeEach(async () => {
  userId = await createUser('contadora@example.com');
  orgA = await createOrganization('101000001');
  orgB = await createOrganization('101000002');
});

async function sessionFor(activeOrganizationId: Types.ObjectId) {
  const { token } = await createUserSession(userId, activeOrganizationId, clock.now());
  return `${SESSION_COOKIE}=${token}`;
}

const uploadCertificate = (cookie: string) =>
  request(app).post('/certificates').set('Cookie', cookie);
const check = (cookie: string, permission: string) =>
  request(app).get(`/check/${permission}`).set('Cookie', cookie);

describe('requirePermission', () => {
  it('rejects a non-owner whose role lacks the permission', async () => {
    const role = await createRole(orgA, 'facturador', [
      'billing.invoices.view',
      'billing.invoices.manage',
    ]);
    await addMembership(userId, orgA, role);

    const res = await uploadCertificate(await sessionFor(orgA));

    expect(res.status).toBe(403);
    expect(apiErrorBodySchema.parse(res.body).error).toEqual({
      code: 'FORBIDDEN',
      message: 'No tiene permiso para realizar esta acción.',
    });
  });

  it('admits a role that grants the permission', async () => {
    await addMembership(
      userId,
      orgA,
      await createRole(orgA, 'contador', ['billing.certificates.manage']),
    );

    expect((await uploadCertificate(await sessionFor(orgA))).status).toBe(204);
  });

  it.each([
    [['billing.customers.manage'], 204],
    [['billing.invoices.manage'], 204],
    [['billing.invoices.view', 'billing.roles'], 403],
  ])('with alternatives, admits a role granting any of them: %j → %i', async (granted, status) => {
    await addMembership(userId, orgA, await createRole(orgA, 'rol', granted));

    const res = await request(app)
      .get('/customers')
      .set('Cookie', await sessionFor(orgA));

    expect(res.status).toBe(status);
  });

  it('admits a role with the master permission through every check', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    const cookie = await sessionFor(orgA);

    for (const permission of PERMISSIONS) {
      expect((await check(cookie, permission)).status, permission).toBe(204);
    }
  });

  it("admits the Organization's owner whatever their role grants", async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'vacío', []), { isOrgOwner: true });

    expect((await uploadCertificate(await sessionFor(orgA))).status).toBe(204);
  });

  it('checks the role of whichever Organization the session currently acts for', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'admin', ['billing.access']));
    await addMembership(userId, orgB, await createRole(orgB, 'staff', ['billing.invoices.view']));

    expect((await uploadCertificate(await sessionFor(orgA))).status).toBe(204);
    expect((await uploadCertificate(await sessionFor(orgB))).status).toBe(403);
    expect((await check(await sessionFor(orgB), 'billing.invoices.view')).status).toBe(204);
  });

  it('makes owning one Organization grant nothing in another', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'vacío', []), { isOrgOwner: true });
    await addMembership(userId, orgB, await createRole(orgB, 'vacío', []));

    expect((await uploadCertificate(await sessionFor(orgB))).status).toBe(403);
  });

  it("never uses another Organization's role, even if a membership points at one", async () => {
    const roleOfB = await createRole(orgB, 'admin', ['billing.access']);
    await addMembership(userId, orgA, roleOfB);

    expect((await uploadCertificate(await sessionFor(orgA))).status).toBe(403);
  });

  it('applies a role change on the very next request', async () => {
    const role = await createRole(orgA, 'contador', ['billing.certificates.manage']);
    await addMembership(userId, orgA, role);
    const cookie = await sessionFor(orgA);
    expect((await uploadCertificate(cookie)).status).toBe(204);

    await runWithTenant(orgA, () => Role.updateOne({ _id: role }, { permissions: [] }));

    expect((await uploadCertificate(cookie)).status).toBe(403);
  });

  it('applies a lost ownership on the very next request', async () => {
    await addMembership(userId, orgA, await createRole(orgA, 'vacío', []), { isOrgOwner: true });
    const cookie = await sessionFor(orgA);
    expect((await uploadCertificate(cookie)).status).toBe(204);

    await OrganizationMembership.updateOne({ userId, organizationId: orgA }, { isOrgOwner: false });

    expect((await uploadCertificate(cookie)).status).toBe(403);
  });

  it('denies a deleted role', async () => {
    const role = await createRole(orgA, 'contador', ['billing.certificates.manage']);
    await addMembership(userId, orgA, role);
    await runWithTenant(orgA, () => Role.deleteOne({ _id: role }));

    expect((await uploadCertificate(await sessionFor(orgA))).status).toBe(403);
  });

  it('refuses to run outside tenantFromSession (a wiring bug, never an open door)', async () => {
    const unwired = express();
    unwired.get('/x', requirePermission('billing.reports.view'), (_req, res) => {
      res.status(204).end();
    });
    unwired.use(errorHandler(pino({ level: 'silent' })));

    expect((await request(unwired).get('/x')).status).toBe(500);
  });
});
