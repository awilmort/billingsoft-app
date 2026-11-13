import { randomBytes } from 'node:crypto';
import express, { type RequestHandler } from 'express';
import { apiErrorBodySchema } from '@billingsoft/shared';
import { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { useTestDatabase } from '../../test/database';
import { errorHandler } from '../middleware/errorHandler';
import { hashToken } from '../lib/token';
import { ApiClient } from '../modules/apiClients/apiClient.model';
import { OrganizationMembership } from '../modules/memberships/membership.model';
import { Organization } from '../modules/organizations/organization.model';
import { Sequence } from '../modules/sequences/sequence.model';
import { User } from '../modules/users/user.model';
import { tenantFromApiKey, tenantFromSession } from './organizationResolution';
import { getTenantContext, runWithTenant } from './tenantContext';

useTestDatabase();

/** Stands in for the session layer (plan 1.2): the test names the user and active Organization. */
const testSession: RequestHandler = (req, _res, next) => {
  const userId = req.get('X-Test-User');
  if (userId) {
    const active = req.get('X-Test-Active-Organization');
    req.user = {
      userId: new Types.ObjectId(userId),
      activeOrganizationId: active ? new Types.ObjectId(active) : null,
    };
  }
  next();
};

/** Reports the tenant context the request ended up in and the tenant data it can see. */
const probe: RequestHandler = async (_req, res) => {
  const context = getTenantContext();
  const sequences = await Sequence.find();
  res.json({
    organizationId: context?.kind === 'tenant' ? String(context.organizationId) : null,
    sequenceOrganizations: sequences.map((sequence) => String(sequence.organizationId)),
  });
};

const probeBodySchema = z.object({
  organizationId: z.string().nullable(),
  sequenceOrganizations: z.array(z.string()),
});

const probeBody = (res: { body: unknown }) => probeBodySchema.parse(res.body);
const errorOf = (res: { body: unknown }) => apiErrorBodySchema.parse(res.body).error;

const app = express();
app.get('/dashboard/probe', testSession, tenantFromSession, probe);
app.get('/v1/probe', tenantFromApiKey, probe);
app.use(errorHandler(pino({ level: 'silent' })));

let orgA: Types.ObjectId;
let orgB: Types.ObjectId;
let userId: Types.ObjectId;

beforeEach(async () => {
  orgA = (await Organization.create({ razonSocial: 'Empresa A', rnc: '101000001', plan: 'custom' }))
    ._id;
  orgB = (await Organization.create({ razonSocial: 'Empresa B', rnc: '101000002', plan: 'custom' }))
    ._id;
  userId = (await User.create({ email: 'contadora@example.com', name: 'Contadora' }))._id;

  for (const organizationId of [orgA, orgB]) {
    await runWithTenant(organizationId, () =>
      Sequence.create({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 100,
        next: 1,
        expiresOn: '2099-12-31',
      }),
    );
  }
});

function addMembership(organizationId: Types.ObjectId) {
  return OrganizationMembership.create({
    userId,
    organizationId,
    roleId: new Types.ObjectId(),
  });
}

function dashboard(activeOrganizationId?: Types.ObjectId) {
  const req = request(app).get('/dashboard/probe').set('X-Test-User', String(userId));
  return activeOrganizationId
    ? req.set('X-Test-Active-Organization', String(activeOrganizationId))
    : req;
}

describe('tenantFromSession', () => {
  it('scopes a user with memberships in two Organizations to whichever one the session names', async () => {
    await addMembership(orgA);
    await addMembership(orgB);

    const asA = await dashboard(orgA);
    const asB = await dashboard(orgB);

    expect(asA.status).toBe(200);
    expect(probeBody(asA)).toEqual({
      organizationId: String(orgA),
      sequenceOrganizations: [String(orgA)],
    });
    expect(probeBody(asB)).toEqual({
      organizationId: String(orgB),
      sequenceOrganizations: [String(orgB)],
    });
  });

  it('refuses an Organization the user holds no membership in', async () => {
    await addMembership(orgA);

    const res = await dashboard(orgB);

    expect(res.status).toBe(403);
    expect(errorOf(res).code).toBe('FORBIDDEN');
  });

  it('cuts access on the next request once the membership is removed', async () => {
    const membership = await addMembership(orgA);
    expect((await dashboard(orgA)).status).toBe(200);

    membership.isActive = false;
    await membership.save();

    expect((await dashboard(orgA)).status).toBe(403);
  });

  it('cuts access once the Organization is deactivated', async () => {
    await addMembership(orgA);
    await Organization.updateOne({ _id: orgA }, { isActive: false });

    expect((await dashboard(orgA)).status).toBe(403);
  });

  it('asks a signed-in user without an active Organization to pick one', async () => {
    await addMembership(orgA);

    const res = await dashboard();

    expect(res.status).toBe(403);
    expect(errorOf(res).message).toMatch(/Seleccione una organización/);
  });

  it('refuses a request without a signed-in user', async () => {
    const res = await request(app).get('/dashboard/probe');

    expect(res.status).toBe(401);
    expect(errorOf(res).code).toBe('UNAUTHENTICATED');
  });

  it('keeps parallel requests for different Organizations apart', async () => {
    await addMembership(orgA);
    await addMembership(orgB);

    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        const organizationId = i % 2 === 0 ? orgA : orgB;
        return dashboard(organizationId).then((res) => ({ organizationId, body: probeBody(res) }));
      }),
    );

    for (const { organizationId, body } of responses) {
      expect(body).toEqual({
        organizationId: String(organizationId),
        sequenceOrganizations: [String(organizationId)],
      });
    }
  });
});

describe('tenantFromApiKey', () => {
  async function issueKey(organizationId: Types.ObjectId) {
    const key = randomBytes(32).toString('base64url');
    const client = await ApiClient.create({
      organizationId,
      keyHash: hashToken(key),
      prefix: key.slice(0, 8),
    });
    return { key, client };
  }

  const callWith = (authorization?: string) => {
    const req = request(app).get('/v1/probe');
    return authorization ? req.set('Authorization', authorization) : req;
  };

  it("scopes the request to the key's Organization", async () => {
    const { key } = await issueKey(orgB);

    const res = await callWith(`Bearer ${key}`);

    expect(res.status).toBe(200);
    expect(probeBody(res)).toEqual({
      organizationId: String(orgB),
      sequenceOrganizations: [String(orgB)],
    });
  });

  describe('API access', () => {
    it('is not part of the Esencial plan: its keys are refused', async () => {
      const { key } = await issueKey(orgA);
      await Organization.updateOne({ _id: orgA }, { plan: 'essential' });

      const res = await callWith(`Bearer ${key}`);

      expect(res.status).toBe(403);
      expect(errorOf(res).message).toBe('This organization’s plan does not include API access.');
    });

    it.each(['pro', 'max', 'partner', 'custom'])('belongs to the %s plan', async (plan) => {
      const { key } = await issueKey(orgA);
      await Organization.updateOne({ _id: orgA }, { plan });

      expect((await callWith(`Bearer ${key}`)).status).toBe(200);
    });

    it('never belongs to a partner’s customer, whatever its plan: the partner acts for it', async () => {
      const { key } = await issueKey(orgA);
      await Organization.updateOne(
        { _id: orgA },
        { plan: 'max', partnerId: orgB, externalRef: 't1' },
        { overwriteImmutable: true },
      );

      expect((await callWith(`Bearer ${key}`)).status).toBe(403);
    });
  });

  it('refuses a revoked key', async () => {
    const { key, client } = await issueKey(orgA);
    client.isActive = false;
    await client.save();

    expect((await callWith(`Bearer ${key}`)).status).toBe(401);
  });

  it.each([
    ['no Authorization header', undefined],
    ['an unknown key', 'Bearer not-a-real-key'],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty bearer token', 'Bearer '],
  ])('refuses %s', async (_name, authorization) => {
    const res = await callWith(authorization);

    expect(res.status).toBe(401);
    expect(errorOf(res).code).toBe('UNAUTHENTICATED');
  });

  it('refuses a key whose Organization is deactivated', async () => {
    const { key } = await issueKey(orgA);
    await Organization.updateOne({ _id: orgA }, { isActive: false });

    expect((await callWith(`Bearer ${key}`)).status).toBe(403);
  });

  it('stores only the hash of a key, never the key itself', async () => {
    const { key, client } = await issueKey(orgA);

    expect(client.keyHash).toBe(hashToken(key));
    expect(client.keyHash).not.toContain(key);
    expect(client.keyHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
