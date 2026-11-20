import {
  apiErrorBodySchema,
  invitationPreviewSchema,
  invitationResponseSchema,
  teamMemberResponseSchema,
  teamResponseSchema,
  type TeamMember,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { browserHeaders, buildTestApp, type TestOutbox } from '../../../test/app';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { addMembership, createOrganization, createRole, createUser } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { Invitation } from '../invitations/invitation.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { MAX_PENDING_INVITATIONS } from './team.service';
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
const invitation = (body: unknown) => invitationResponseSchema.parse(body).invitation;

/** An added member of the organization: invited, and accepted as a new person. */
async function joined(email = 'luis@example.com') {
  await invite({ email });
  const token = outbox.latestTokenFor(email);
  const res = await request(app)
    .post('/api/auth/invitation/accept')
    .set(browserHeaders)
    .send({ token, newPassword: 'a long enough password' });
  expect(res.status).toBe(204);
  return String((await User.findOne({ email }))!._id);
}
const audit = () => runWithTenant(organizationId, () => AuditEvent.find().sort({ _id: 1 }).lean());

/** A member of the Organization with a password, signed in. */
const colleague = (permissions: string[]) => dashboardUser(app, organizationId, permissions);

describe('inviting', () => {
  it('sends an invitation and adds nobody: no account, no membership, until it is accepted', async () => {
    const res = await invite();

    expect(res.status).toBe(201);
    expect(invitation(res.body)).toMatchObject({
      name: 'Luis Gómez',
      email: 'luis@example.com',
      roleName: 'contador',
    });
    expect(await User.countDocuments({ email: 'luis@example.com' })).toBe(0);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.to).toBe('luis@example.com');
    expect(outbox.messages[0]!.text).toContain('/aceptar-invitacion?token=');
    expect(await audit()).toMatchObject([
      { action: 'user.invited', actor: `user:${String(admin.userId)}` },
    ]);
    const list = teamResponseSchema.parse((await admin.get('/users')).body);
    expect(list.invitations.map((entry) => entry.email)).toEqual(['luis@example.com']);
    expect(list.members.map((m) => m.email)).not.toContain('luis@example.com');
  });

  it('answers the same whether or not the address has an account, never revealing one', async () => {
    await createUser('ana@example.com', 'Ana Original');
    const known = await invite({ name: 'Otro Nombre', email: 'ANA@example.com' });
    const unknown = await invite({ name: 'Otro Nombre', email: 'nadie@example.com' });

    expect(known.status).toBe(201);
    expect(unknown.status).toBe(201);
    // The invitation echoes what the inviter typed, not the account's own name or id.
    expect(invitation(known.body)).toMatchObject({ name: 'Otro Nombre' });
    expect(Object.keys(invitation(known.body)).sort()).toEqual(
      Object.keys(invitation(unknown.body)).sort(),
    );
    expect(await OrganizationMembership.countDocuments({ organizationId })).toBe(1);
  });

  it('replaces a waiting invitation to the same mailbox, in any alias, and revokes the old link', async () => {
    await invite({ email: 'luis@gmail.com' });
    const oldToken = outbox.latestTokenFor('luis@gmail.com');
    const other = String(await createRole(organizationId, 'gerente', []));

    await invite({ email: 'l.u.i.s+facturas@gmail.com', roleId: other });

    const pending = await Invitation.find({ organizationId, state: 'pending' });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.email).toBe('l.u.i.s+facturas@gmail.com');
    const stale = await request(app)
      .post('/api/auth/invitation/accept')
      .set(browserHeaders)
      .send({ token: oldToken, newPassword: 'a long enough password' });
    expect(stale.status).toBe(400);
  });

  it.each([
    ['someone already in the organization', 'ya forma parte'],
    ['someone deactivated in it', 'reactívela'],
  ])('refuses %s', async (kind, message) => {
    const id = await joined();
    if (kind.includes('deactivated')) await admin.patch(`/users/${id}`, { isActive: false });

    const res = await invite({ email: 'luis@example.com' });

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields!.email).toContain(message);
  });

  it('refuses a role of another organization, as unknown', async () => {
    const otherRole = await createRole(await createOrganization('131000002'), 'ajeno', []);

    const res = await invite({ roleId: String(otherRole) });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('roleId');
    expect(await Invitation.countDocuments()).toBe(0);
  });

  it('bounds the invitations waiting at once, so it cannot be used to mail strangers in bulk', async () => {
    for (let i = 0; i < MAX_PENDING_INVITATIONS; i += 1) {
      await Invitation.create({
        organizationId,
        email: `x${i}@example.com`,
        emailCanonical: `x${i}@example.com`,
        name: 'X',
        roleId: staffRoleId,
        invitedBy: admin.userId,
        tokenHash: `hash${i}`,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
    }

    const res = await invite({ email: 'one-more@example.com' });

    expect(res.status).toBe(409);
    expect(await Invitation.countDocuments()).toBe(MAX_PENDING_INVITATIONS);
  });

  it('can be cancelled: the link stops working, audited, and only by this organization', async () => {
    const created = invitation((await invite()).body);
    const token = outbox.latestTokenFor('luis@example.com');
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.users',
    ]);

    expect((await other.delete(`/users/invitations/${created.id}`)).status).toBe(404);
    expect((await admin.delete(`/users/invitations/${created.id}`)).status).toBe(204);

    const res = await request(app)
      .post('/api/auth/invitation/accept')
      .set(browserHeaders)
      .send({ token, newPassword: 'a long enough password' });
    expect(res.status).toBe(400);
    expect((await audit()).map((event) => event.action)).toEqual([
      'user.invited',
      'invitation.revoked',
    ]);
  });
});

describe('accepting an invitation', () => {
  const accept = (body: object, cookie?: string) =>
    request(app)
      .post('/api/auth/invitation/accept')
      .set(browserHeaders)
      .set('Cookie', cookie ?? '')
      .send(body);

  it('creates the account and the membership of someone new, who then signs in', async () => {
    await invite();
    const token = outbox.latestTokenFor('luis@example.com');

    const preview = await request(app)
      .get(`/api/auth/invitation?token=${token}`)
      .set(browserHeaders);
    expect(preview.body).toEqual({
      organizationName: 'Empresa 131000001',
      email: 'luis@example.com',
      needsPassword: true,
    });

    expect((await accept({ token })).status).toBe(400); // a new person must choose a password
    expect((await accept({ token, newPassword: 'a long enough password' })).status).toBe(204);

    const user = await User.findOne({ email: 'luis@example.com' }).select('+passwordHash');
    expect(user).toMatchObject({ name: 'Luis Gómez', isActive: true });
    expect(user!.emailVerifiedAt).toBeTruthy();
    expect(user!.passwordHash).toBeTruthy();
    const membership = await OrganizationMembership.findOne({ userId: user!._id, organizationId });
    expect(membership).toMatchObject({ isActive: true, isOrgOwner: false });
    expect((await audit()).map((event) => event.action)).toContain('invitation.accepted');
  });

  it('is single-use: the same link cannot be used twice', async () => {
    await invite();
    const token = outbox.latestTokenFor('luis@example.com');

    expect((await accept({ token, newPassword: 'a long enough password' })).status).toBe(204);
    expect((await accept({ token, newPassword: 'another long password' })).status).toBe(400);
    expect(await OrganizationMembership.countDocuments({ organizationId })).toBe(2);
  });

  it('does not attach an existing account to the organization on the link alone', async () => {
    const existing = await createUser('ana@example.com', 'Ana Original');
    await invite({ email: 'ana@example.com' });
    const token = outbox.latestTokenFor('ana@example.com');

    const preview = await request(app)
      .get(`/api/auth/invitation?token=${token}`)
      .set(browserHeaders);
    expect(invitationPreviewSchema.parse(preview.body).needsPassword).toBe(false);

    const anonymous = await accept({ token });
    expect(anonymous.status).toBe(401);
    expect(await OrganizationMembership.countDocuments({ userId: existing })).toBe(0);
  });

  it('adds an existing account that accepts signed in as itself, and nobody else’s', async () => {
    const { loginToDashboard, sessionCookie } = await import('../../../test/session');
    const existing = await createUser('ana@example.com', 'Ana Original');
    await createUser('eve@example.com', 'Eve');
    await invite({ email: 'ana@example.com' });
    const token = outbox.latestTokenFor('ana@example.com');

    const asEve = sessionCookie(await loginToDashboard(app, 'eve@example.com'));
    expect((await accept({ token }, asEve)).status).toBe(401);

    const asAna = sessionCookie(await loginToDashboard(app, 'ana@example.com'));
    expect((await accept({ token }, asAna)).status).toBe(204);
    expect(await OrganizationMembership.countDocuments({ userId: existing, organizationId })).toBe(
      1,
    );
    expect(await User.countDocuments({ email: 'ana@example.com' })).toBe(1);
  });

  it('refuses an expired invitation', async () => {
    await invite();
    const token = outbox.latestTokenFor('luis@example.com');
    await Invitation.updateOne({}, { expiresAt: new Date('2020-01-01T00:00:00Z') });

    expect((await accept({ token, newPassword: 'a long enough password' })).status).toBe(400);
    expect(await User.countDocuments({ email: 'luis@example.com' })).toBe(0);
  });

  it('is refused when the plan has no user left, and nothing is consumed', async () => {
    await invite();
    const token = outbox.latestTokenFor('luis@example.com');
    const { Organization } = await import('../organizations/organization.model');
    await Organization.updateOne({ _id: organizationId }, { plan: 'essential' });
    for (let i = 0; i < 5; i += 1) await colleague([]);

    const res = await accept({ token, newPassword: 'a long enough password' });

    expect(res.status).toBe(409);
    expect(await Invitation.countDocuments({ state: 'pending' })).toBe(1);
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
    await joined();

    const list = teamResponseSchema.parse((await admin.get('/users')).body);

    expect(list.members.map((m: TeamMember) => [m.email, m.roleName, m.pending])).toEqual(
      expect.arrayContaining([['luis@example.com', 'contador', false]]),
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
