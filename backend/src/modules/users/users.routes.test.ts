import {
  apiErrorBodySchema,
  teamMemberResponseSchema,
  teamResponseSchema,
  type TeamMember,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, type TestOutbox } from '../../../test/app';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { User } from './user.model';

useTestDatabase();

let app: Express;
let outbox: TestOutbox;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let staffRoleId: string;

beforeEach(async () => {
  ({ app, outbox } = buildTestApp());
  organizationId = await createOrganization('131000001');
  admin = await dashboardUser(app, organizationId, ['billing.users']);
  staffRoleId = String(await createRole(organizationId, 'contador', ['billing.invoices.view']));
});

const invite = (body: object = {}, as = admin) =>
  as.post('/users', {
    name: 'Luis Gómez',
    email: 'luis@example.com',
    roleId: staffRoleId,
    ...body,
  });

const member = (body: unknown) => teamMemberResponseSchema.parse(body).member;
const audit = () => runWithTenant(organizationId, () => AuditEvent.find().sort({ _id: 1 }).lean());

/** A member of the Organization with a password, signed in. */
const colleague = (permissions: string[]) => dashboardUser(app, organizationId, permissions);

describe('inviting', () => {
  it('creates a user without a password, emails them a link, and audits it', async () => {
    const res = await invite();

    expect(res.status).toBe(201);
    expect(member(res.body)).toMatchObject({
      name: 'Luis Gómez',
      email: 'luis@example.com',
      roleName: 'contador',
      isActive: true,
      isOrgOwner: false,
      pending: true,
    });
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.to).toBe('luis@example.com');
    expect(outbox.messages[0]!.text).toContain('/activar-cuenta?token=');
    expect(await audit()).toMatchObject([
      { action: 'user.invited', actor: `user:${String(admin.userId)}` },
    ]);
  });

  it('gives an existing user a membership, keeping their account and sending no link', async () => {
    const existing = await createUser('ana@example.com', 'Ana Original');

    const res = await invite({ name: 'Otro Nombre', email: 'ANA@example.com' });

    expect(member(res.body)).toMatchObject({ name: 'Ana Original', pending: false });
    expect(await OrganizationMembership.countDocuments({ userId: existing })).toBe(1);
    expect(outbox.messages).toHaveLength(0);
  });

  it.each([
    [
      'someone already in the organization',
      () => Promise.resolve('luis@example.com'),
      'ya forma parte',
    ],
    [
      'someone deactivated in it',
      async () => {
        const id = member((await invite()).body).userId;
        await admin.patch(`/users/${id}`, { isActive: false });
        return 'luis@example.com';
      },
      'reactívela',
    ],
    [
      'a user deactivated in BillingSoft',
      async () => {
        await User.updateOne({ email: 'off@example.com' }, { isActive: false }, { upsert: true });
        return 'off@example.com';
      },
      'desactivado en BillingSoft',
    ],
  ])('refuses %s', async (_case, setup, message) => {
    if (_case === 'someone already in the organization') await invite();
    const email = await setup();

    const res = await invite({ email });

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields!.email).toContain(message);
  });

  it('refuses a role of another organization, as unknown', async () => {
    const otherRole = await createRole(await createOrganization('131000002'), 'ajeno', []);

    const res = await invite({ roleId: String(otherRole) });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('roleId');
    expect(await User.countDocuments({ email: 'luis@example.com' })).toBe(0);
  });
});

describe('changing a membership', () => {
  it('changes the role, audited, and it applies on the user’s next request', async () => {
    const worker = await colleague(['billing.invoices.view']);
    const manager = String(
      await createRole(organizationId, 'gerente', ['billing.sequences.manage']),
    );
    expect((await worker.get('/sequences')).status).toBe(403);

    const res = await admin.patch(`/users/${worker.userId}`, { roleId: manager });

    expect(member(res.body).roleName).toBe('gerente');
    expect((await worker.get('/sequences')).status).toBe(200);
    expect(await audit()).toMatchObject([
      { action: 'membership.role_changed', details: { to: 'gerente' } },
    ]);
  });

  it('deactivates and reactivates: access ends on the next request and returns', async () => {
    const worker = await colleague(['billing.invoices.view']);
    expect((await worker.get('/documents')).status).toBe(200);

    await admin.patch(`/users/${worker.userId}`, { isActive: false });
    expect((await worker.get('/documents')).status).toBe(403);

    await admin.patch(`/users/${worker.userId}`, { isActive: true });
    expect((await worker.get('/documents')).status).toBe(200);
    expect((await audit()).map((event) => event.action)).toEqual([
      'membership.deactivated',
      'membership.reactivated',
    ]);
  });

  it('never changes the owner or oneself, and audits nothing when nothing changes', async () => {
    const ownerId = await createUser('owner@example.com');
    await addMembership(ownerId, organizationId, await createRole(organizationId, 'dueño', []), {
      isOrgOwner: true,
    });
    const worker = await colleague([]);

    expect((await admin.patch(`/users/${String(ownerId)}`, { isActive: false })).status).toBe(409);
    expect((await admin.patch(`/users/${admin.userId}`, { isActive: false })).status).toBe(409);
    await admin.patch(`/users/${worker.userId}`, { isActive: true });

    expect(await audit()).toEqual([]);
    expect((await admin.patch(`/users/${worker.userId}`, {})).status).toBe(400);
  });
});

describe('listing', () => {
  it('lists the organization’s members with their roles, and the roles to choose', async () => {
    await invite();

    const list = teamResponseSchema.parse((await admin.get('/users')).body);

    expect(list.members.map((m: TeamMember) => [m.email, m.roleName, m.pending])).toEqual(
      expect.arrayContaining([['luis@example.com', 'contador', true]]),
    );
    expect(list.roles.map((role) => role.name)).toContain('contador');
  });
});

describe('permissions and isolation', () => {
  it('needs billing.users for every route', async () => {
    const worker = await colleague(['billing.invoices.manage']);

    expect((await worker.get('/users')).status).toBe(403);
    expect((await invite({}, worker)).status).toBe(403);
    expect((await worker.patch(`/users/${admin.userId}`, { isActive: false })).status).toBe(403);
  });

  it('never shows or changes another organization’s members: 404, as if unknown', async () => {
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.users',
    ]);
    const worker = await colleague([]);

    expect(teamResponseSchema.parse((await other.get('/users')).body).members).toHaveLength(1);
    expect((await other.patch(`/users/${worker.userId}`, { isActive: false })).status).toBe(404);
    expect(await runWithTenant(organizationId, () => AuditEvent.countDocuments())).toBe(0);
  });
});
