import {
  createdApiKeyResponseSchema,
  linkRequestResponseSchema,
  ORGANIZATION_HEADER,
  organizationProviderSchema,
  partnerOrganizationResponseSchema,
  partnerStatementResponseSchema,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  billingOrganization,
  billingTestApp,
  startPlanOn,
  type BillingTestApp,
} from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { FakeHandyPay } from '../../../test/fakeHandyPay';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { BillingCharge } from '../billing/billingCharge.model';
import { createCharges } from '../billing/charges.service';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { WebhookEndpoint } from '../webhooks/webhook.model';
import { LinkRequestModel } from './linkRequest.model';

useTestDatabase();

const ISSUER_RNC = '131000009';
const RNC = '131000002';
const DAY = 86_400_000;

let context: BillingTestApp;
let provider: FakeHandyPay;
let partnerId: Types.ObjectId;
let partnerKey: string;
let companyId: Types.ObjectId;
let owner: Awaited<ReturnType<typeof billingOrganization>>['admin'];

const v1 = (
  method: 'get' | 'post' | 'delete',
  path: string,
  { body, key = partnerKey, customer }: { body?: object; key?: string; customer?: string } = {},
) => {
  const req = request(context.app)[method](`/v1${path}`).set('Authorization', `Bearer ${key}`);
  if (customer) req.set(ORGANIZATION_HEADER, customer);
  return req.send(body);
};
const ask = (externalRef = 'tenant-1', rnc = RNC) =>
  v1('post', '/partner/link-requests', { body: { rnc, externalRef } });
const asked = async () => linkRequestResponseSchema.parse((await ask()).body).linkRequest;
const company = async () => (await Organization.findById(companyId))!;
const linked = async () => {
  const { id } = await asked();
  expect((await owner.post(`/provider/requests/${id}/approve`)).status).toBe(204);
};
const charges = () =>
  createCharges({
    logger: pino({ level: 'silent' }),
    now: context.clock.now,
    emailSender: context.outbox,
    appOrigin: 'http://app.test',
  });
const subjects = (to: string) =>
  context.outbox.messages.filter((email) => email.to === to).map((email) => email.subject);

beforeEach(async () => {
  provider = new FakeHandyPay();
  context = billingTestApp({ DGII_DIRECTORY_RNC: ISSUER_RNC }, { collectionProvider: provider });
  const partner = await billingOrganization(context, '131000001');
  partnerId = partner.organizationId;
  await Organization.updateOne(
    { _id: partnerId },
    { plan: 'partner', razonSocial: 'Socio, S.R.L.', email: 'socio@example.com' },
  );
  await startPlanOn(partnerId);
  partnerKey = createdApiKeyResponseSchema.parse(
    (await partner.admin.post('/api-keys', { name: 'Software' })).body,
  ).key;
  const existing = await billingOrganization(context, RNC);
  companyId = existing.organizationId;
  owner = existing.admin;
  await OrganizationMembership.updateMany({ organizationId: companyId }, { isOrgOwner: true });
  await Organization.updateOne({ _id: companyId }, { plan: 'pro', email: 'empresa@example.com' });
});

describe('a partner asks to manage an Organization that already exists', () => {
  it('changes nothing until its owner approves it, and then acts for it as for any customer', async () => {
    const pending = await asked();
    expect(pending).toMatchObject({ status: 'pending', rnc: RNC, externalRef: 'tenant-1' });
    expect(pending.organizationId).toBeUndefined();
    expect((await v1('get', '/config/test', { customer: String(companyId) })).status).toBe(404);

    const seen = organizationProviderSchema.parse((await owner.get('/provider')).body);
    expect(seen).toMatchObject({
      provider: null,
      requests: [{ id: pending.id, provider: 'Socio, S.R.L.' }],
      canDecide: true,
    });

    expect((await owner.post(`/provider/requests/${pending.id}/approve`)).status).toBe(204);
    const { linkRequest } = linkRequestResponseSchema.parse(
      (await v1('get', `/partner/link-requests/${pending.id}`)).body,
    );
    expect(linkRequest).toMatchObject({ status: 'approved', organizationId: String(companyId) });
    expect((await v1('get', '/config/test', { customer: String(companyId) })).status).toBe(200);
    const customer = partnerOrganizationResponseSchema.parse(
      (await v1('get', `/partner/organizations/${String(companyId)}`)).body,
    ).organization;
    expect(customer).toMatchObject({ externalRef: 'tenant-1', rnc: RNC, certificate: 'valid' });
    expect(customer.linkedAt).toBeDefined();

    // Its owner still signs in, and sees who manages it.
    expect((await owner.get('/provider')).body).toMatchObject({
      provider: { name: 'Socio, S.R.L.' },
      requests: [],
    });
    const actions = async (id: Types.ObjectId) =>
      (await runWithTenant(id, () => AuditEvent.find().lean())).map((event) => event.action);
    expect(await actions(partnerId)).toEqual(
      expect.arrayContaining(['partner.link_requested', 'partner.organization_linked']),
    );
    expect(await actions(companyId)).toContain('provider.linked');
  });

  it('stops the Organization’s own keys and webhook, so the partner can register its own', async () => {
    const own = createdApiKeyResponseSchema.parse(
      (await owner.post('/api-keys', { name: 'Propia' })).body,
    ).key;
    await runWithTenant(companyId, () =>
      WebhookEndpoint.create({ url: 'https://empresa.example/hook', secret: 'sealed' }),
    );
    expect((await owner.get('/provider')).body).toMatchObject({ usesApi: true });
    await linked();
    expect((await v1('get', '/config/test', { key: own })).status).toBe(403);
    expect(await runWithTenant(companyId, () => WebhookEndpoint.countDocuments())).toBe(0);

    // Unlinked, its key works again.
    expect((await owner.delete('/provider')).status).toBe(204);
    expect((await v1('get', '/config/test', { key: own })).status).toBe(200);
  });

  it('is refused for an unknown RNC, a partner, BillingSoft’s own, a locked one or one already managed', async () => {
    expect((await ask('t', '131000077')).status).toBe(404);
    expect((await ask('t', '131000001')).status).toBe(409);
    await billingOrganization(context, ISSUER_RNC);
    expect((await ask('t', ISSUER_RNC)).status).toBe(409);
    await Organization.updateOne(
      { _id: companyId },
      { lock: { reason: 'operator', at: context.clock.now() } },
    );
    expect((await ask()).status).toBe(409);
    await Organization.updateOne({ _id: companyId }, { $unset: { lock: 1 } });
    await linked();
    expect((await ask('tenant-2')).status).toBe(409);
    // A key that is not a partner's cannot ask.
    const other = await billingOrganization(context, '131000003');
    await Organization.updateOne({ _id: other.organizationId }, { plan: 'pro' });
    const key = createdApiKeyResponseSchema.parse(
      (await other.admin.post('/api-keys', { name: 'x' })).body,
    ).key;
    expect(
      (await v1('post', '/partner/link-requests', { key, body: { rnc: RNC, externalRef: 'x' } }))
        .status,
    ).toBe(403);
  });

  it('is answered only by the owner, once, and within its days', async () => {
    const { id } = await asked();
    await OrganizationMembership.updateMany({ organizationId: companyId }, { isOrgOwner: false });
    expect((await owner.post(`/provider/requests/${id}/approve`)).status).toBe(403);
    expect((await owner.get('/provider')).body).toMatchObject({ canDecide: false });
    await OrganizationMembership.updateMany({ organizationId: companyId }, { isOrgOwner: true });

    expect((await owner.post(`/provider/requests/${id}/reject`)).status).toBe(204);
    expect((await owner.post(`/provider/requests/${id}/approve`)).status).toBe(409);
    expect((await v1('get', `/partner/link-requests/${id}`)).body).toMatchObject({
      linkRequest: { status: 'rejected' },
    });

    const second = await asked();
    expect(second.id).not.toBe(id);
    // Asking again renews the same request.
    expect((await asked()).id).toBe(second.id);
    await LinkRequestModel.updateOne(
      { _id: second.id },
      { expiresAt: new Date(context.clock.now().getTime() - 1) },
    );
    expect((await owner.post(`/provider/requests/${second.id}/approve`)).status).toBe(409);
    expect((await v1('get', `/partner/link-requests/${second.id}`)).body).toMatchObject({
      linkRequest: { status: 'expired' },
    });
    const third = await asked();
    expect((await v1('delete', `/partner/link-requests/${third.id}`)).status).toBe(204);
    expect((await owner.post(`/provider/requests/${third.id}/approve`)).status).toBe(409);
    expect((await company()).partnerId).toBeUndefined();
  });

  it('never lets another Organization answer or read it', async () => {
    const { id } = await asked();
    const other = await billingOrganization(context, '131000003');
    await OrganizationMembership.updateMany(
      { organizationId: other.organizationId },
      { isOrgOwner: true },
    );
    expect((await other.admin.post(`/provider/requests/${id}/approve`)).status).toBe(404);
    expect((await other.admin.get('/provider')).body).toMatchObject({ requests: [] });
  });
});

describe('who pays for a linked Organization', () => {
  /** The company pays by card, and has paid through 10 December 2026. */
  const subscribe = async () => {
    await Organization.updateOne(
      { _id: companyId },
      {
        discount: { kind: 'percent', value: 10 },
        term: {
          anchorAt: new Date('2026-10-10T04:00:00Z'),
          periodMonths: 1,
          periods: 2,
          paidThrough: new Date('2026-12-10T04:00:00Z'),
        },
      },
    );
    await CollectionMandate.collection.insertOne({
      organizationId: companyId,
      status: 'active',
      hpSubscriptionId: 'sub_1',
    });
  };

  it('ends its card and charges the partner from the end of the term it paid', async () => {
    await subscribe();
    expect((await owner.get('/provider')).body).toMatchObject({
      paidThrough: '2026-12-10T04:00:00.000Z',
    });
    await linked();
    expect(provider.canceled).toEqual(['sub_1']);
    const after = await company();
    expect(after.billableSince).toEqual(new Date('2026-12-10T04:00:00Z'));
    expect(after.discount).toBeUndefined();
    const statement = async () =>
      partnerStatementResponseSchema.parse((await v1('get', '/partner/statement')).body).statement;
    expect((await statement()).customers).toEqual([]);

    // The partner's cycles start on the 1st: November and December's charges leave it out…
    const linesOn = async (day: string) => {
      context.clock.advance(new Date(`${day}T15:00:00Z`).getTime() - context.clock.now().getTime());
      await charges().run('system:billing', ISSUER_RNC);
      const charge = await BillingCharge.findOne({ organizationId: partnerId, cycleStart: day });
      return charge!.lines.map((line) => line.description);
    };
    expect((await linesOn('2026-11-01')).filter((line) => /Clientes/.test(line))).toEqual([]);
    expect((await linesOn('2026-12-01')).filter((line) => /Clientes/.test(line))).toEqual([]);
    // …and January's has the 22 days of December since the term ended, and January in full.
    expect((await linesOn('2027-01-01')).filter((line) => /Clientes/.test(line))).toEqual([
      expect.stringMatching(/^Clientes — plan Pro/),
      expect.stringMatching(/prorrateo de 22 de 31 días/),
    ]);
  });

  it('links nothing when the card cannot be ended', async () => {
    await subscribe();
    const { id } = await asked();
    provider.unreachable = true;
    expect((await owner.post(`/provider/requests/${id}/approve`)).status).toBeGreaterThanOrEqual(
      500,
    );
    expect((await company()).partnerId).toBeUndefined();
    provider.unreachable = false;
    expect((await owner.post(`/provider/requests/${id}/approve`)).status).toBe(204);
  });

  it('gives it back to its owner, who has days to choose how to pay, and leaves the partner its debt', async () => {
    await charges().run('system:billing', ISSUER_RNC); // October's charge, made on its day
    await linked();
    context.clock.advance(5 * DAY);
    expect((await v1('delete', `/partner/organizations/${String(companyId)}/link`)).status).toBe(
      204,
    );
    const after = await company();
    expect([after.partnerId, after.externalRef, after.linkedAt]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(after.paymentGraceUntil!.getTime()).toBeGreaterThan(context.clock.now().getTime());
    expect(after.pendingProration!.payerId).toEqual(partnerId);
    expect(after.closedContracts!.map((closed) => String(closed.payerId))).toEqual([
      String(partnerId),
    ]);
    expect((await v1('get', '/config/test', { customer: String(companyId) })).status).toBe(404);
    expect(subjects('empresa@example.com').concat(subjects('socio@example.com'))).toContain(
      'Organización agregada: ' + after.razonSocial,
    );

    context.clock.advance(
      new Date('2026-11-01T15:00:00Z').getTime() - context.clock.now().getTime(),
    );
    await charges().run('system:billing', ISSUER_RNC);
    const charge = await BillingCharge.findOne({
      organizationId: partnerId,
      cycleStart: '2026-11-01',
    });
    expect(charge!.lines.map((line) => line.description)).toEqual([
      expect.stringMatching(/^Tarifa de plataforma/),
      expect.stringMatching(/^Clientes agregados — plan Pro/),
    ]);
    // Free again, it can be asked for again.
    expect((await ask()).status).toBe(201);
  });

  it('is not deactivated by its partner, which would close its owner’s account', async () => {
    await linked();
    const res = await request(context.app)
      .patch(`/v1/partner/organizations/${String(companyId)}`)
      .set('Authorization', `Bearer ${partnerKey}`)
      .send({ isActive: false });
    expect(res.status).toBe(409);
    // And one the partner provisioned has nobody to give it back to.
    const provisioned = await v1('post', '/partner/organizations', {
      body: {
        externalRef: 'tenant-9',
        rnc: '131000050',
        razonSocial: 'Nueva, S.R.L.',
        address: 'Calle 1',
        plan: 'essential',
      },
    });
    const { id } = partnerOrganizationResponseSchema.parse(provisioned.body).organization;
    expect((await v1('delete', `/partner/organizations/${id}/link`)).status).toBe(409);
  });
});
