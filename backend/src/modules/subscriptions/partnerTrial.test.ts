import {
  PARTNER_TRIAL_MAX_DOCUMENTS,
  PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT,
  PARTNER_TRIAL_MAX_TENANTS,
  subscriptionResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { createOrganization, ORGANIZATION_ADDRESS } from '../../../test/fixtures';
import { AuditEvent } from '../audit/auditEvent.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import { documentVerdict, createPartnerTrial } from './partnerTrial';
import type { DashboardUser } from '../../../test/dashboard';

useTestDatabase();

const logger = pino({ level: 'silent' });
const NOW = new Date('2026-10-06T12:00:00Z');
const DAY = 24 * 60 * 60_000;

describe('documentVerdict', () => {
  it('locks everyone once the trial has ended', () => {
    expect(documentVerdict({ ended: true, role: 'tenant', own: 0 })).toBe('ended');
    expect(documentVerdict({ ended: true, role: 'partner', own: 0 })).toBe('ended');
  });

  it('limits a customer and a partner each by its own documents, apart', () => {
    const tenant = PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT;
    expect(documentVerdict({ ended: false, role: 'tenant', own: tenant - 1 })).toBeNull();
    expect(documentVerdict({ ended: false, role: 'tenant', own: tenant })).toBe('tenant_documents');
    // A partner's limit is its own: what its customers issued does not count against it.
    expect(documentVerdict({ ended: false, role: 'partner', own: tenant })).toBeNull();
    expect(
      documentVerdict({ ended: false, role: 'partner', own: PARTNER_TRIAL_MAX_DOCUMENTS - 1 }),
    ).toBeNull();
    expect(
      documentVerdict({ ended: false, role: 'partner', own: PARTNER_TRIAL_MAX_DOCUMENTS }),
    ).toBe('partner_documents');
  });
});

describe('a partner trial', () => {
  const trial = createPartnerTrial({ logger, now: () => NOW });
  let partnerId: Types.ObjectId;

  const partner = (trialEndsAt: Date | null = new Date(NOW.getTime() + 10 * DAY)) =>
    Organization.updateOne(
      { _id: partnerId },
      trialEndsAt
        ? { plan: 'partner', trialEndsAt }
        : { plan: 'partner', $unset: { trialEndsAt: 1 } },
    );

  // `partnerId` never changes once set, so a customer is created with it.
  const customer = async (rnc: string) =>
    (
      await Organization.create({
        razonSocial: `Cliente ${rnc}`,
        rnc,
        plan: 'essential',
        address: ORGANIZATION_ADDRESS,
        partnerId,
        externalRef: rnc,
      })
    )._id;

  let sequence = 0;
  const issued = (organizationId: Types.ObjectId, count: number, environment = 'ecf') =>
    EcfDocument.collection.insertMany(
      Array.from({ length: count }, () => ({
        organizationId,
        encf: `E31FAKE${++sequence}`,
        environment,
        trial: true,
        issuedOn: '2026-10-05',
      })),
    );

  const check = async (id: Types.ObjectId, environment: 'ecf' | 'testecf' = 'ecf') =>
    trial.check((await Organization.findById(id))!, environment);

  beforeEach(async () => {
    partnerId = await createOrganization('131000010');
    await partner();
  });

  it('lets a customer issue up to its own limit, and no more', async () => {
    const id = await customer('131000011');
    await issued(id, PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT - 1);
    // Still on the trial: the document it is about to issue is marked as a trial one.
    await expect(check(id)).resolves.toBe(true);
    await issued(id, 1);
    await expect(check(id)).rejects.toMatchObject({ status: 402, code: 'QUOTA_EXCEEDED' });
  });

  it('limits the partner’s own documents apart from its customers’', async () => {
    const first = await customer('131000011');
    const second = await customer('131000012');
    await issued(first, PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT);
    await issued(second, PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT - 1);
    await issued(partnerId, PARTNER_TRIAL_MAX_DOCUMENTS - 1);

    // What each used does not count against the others.
    await expect(check(second)).resolves.toBe(true);
    await expect(check(partnerId)).resolves.toBe(true);
    await expect(check(first)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    await issued(partnerId, 1);
    await expect(check(partnerId)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    await expect(check(second)).resolves.toBe(true);
  });

  it('does not limit documents issued to the test environments', async () => {
    const id = await customer('131000011');
    await issued(id, PARTNER_TRIAL_MAX_DOCUMENTS, 'testecf');
    await expect(check(id, 'testecf')).resolves.toBe(false);
    await expect(check(id)).resolves.toBe(true);
  });

  it('locks the partner and its customers when it ends unpaid', async () => {
    const id = await customer('131000011');
    await partner(new Date(NOW.getTime() - DAY));
    await expect(check(id)).rejects.toMatchObject({ status: 402, code: 'PAYMENT_REQUIRED' });
    await expect(check(id, 'testecf')).rejects.toMatchObject({ code: 'PAYMENT_REQUIRED' });
    await expect(check(partnerId)).rejects.toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });

  it('limits nothing once the partner pays', async () => {
    const id = await customer('131000011');
    await issued(id, PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT);
    await partner(null);
    await expect(check(id)).resolves.toBe(false);
    await expect(check(partnerId)).resolves.toBe(false);
  });

  it('does not concern an Organization that is not a partner or its customer', async () => {
    const other = await createOrganization('131000099');
    await Organization.updateOne({ _id: other }, { plan: 'essential' });
    await issued(other, PARTNER_TRIAL_MAX_DOCUMENTS + 5);
    await expect(check(other)).resolves.toBe(false);
  });

  it('counts only the documents marked as trial ones: those issued after paying never count', async () => {
    const id = await customer('131000011');
    await issued(id, PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT - 1);
    // A document without the mark (issued once the trial was over) is not one of its documents.
    await EcfDocument.collection.insertOne({
      organizationId: id,
      encf: 'E31FAKEUNMARKED',
      environment: 'ecf',
      issuedOn: '2026-10-05',
    });
    await expect(check(id)).resolves.toBe(true);
  });

  it('allows a few customers while it lasts, and none once it has ended', async () => {
    for (let index = 0; index < PARTNER_TRIAL_MAX_TENANTS; index++) {
      await trial.assertCanAddCustomer((await Organization.findById(partnerId))!);
      await customer(`13100002${index}`);
    }
    await expect(
      trial.assertCanAddCustomer((await Organization.findById(partnerId))!),
    ).rejects.toMatchObject({ status: 402, code: 'QUOTA_EXCEEDED' });

    await partner(null);
    await expect(
      trial.assertCanAddCustomer((await Organization.findById(partnerId))!),
    ).resolves.toBeUndefined();

    await partner(new Date(NOW.getTime() - DAY));
    await expect(
      trial.assertCanAddCustomer((await Organization.findById(partnerId))!),
    ).rejects.toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });

  it('does not count a deactivated customer against the limit', async () => {
    const ids = [];
    for (let index = 0; index < PARTNER_TRIAL_MAX_TENANTS; index++) {
      ids.push(await customer(`13100003${index}`));
    }
    await Organization.updateOne({ _id: ids[0] }, { isActive: false });
    await expect(
      trial.assertCanAddCustomer((await Organization.findById(partnerId))!),
    ).resolves.toBeUndefined();
  });
});

describe('the partner’s subscription during its trial', () => {
  let context: BillingTestApp;
  let app: Express;
  let organizationId: Types.ObjectId;
  let admin: DashboardUser;

  beforeEach(async () => {
    context = billingTestApp();
    ({ app } = context);
    ({ organizationId, admin } = await billingOrganization(context, '131000001'));
    void app;
  });

  const subscription = async () =>
    subscriptionResponseSchema.parse((await admin.get('/subscription')).body).subscription;

  const asPartner = (trialEndsAt: Date) =>
    Organization.updateOne({ _id: organizationId }, { plan: 'partner', trialEndsAt });

  it('is a trial with its limits, until it ends', async () => {
    await asPartner(new Date(context.clock.now().getTime() + 10 * DAY));
    const body = await subscription();
    expect(body.status).toBe('trial');
    expect(body.partnerTrial).toMatchObject({ role: 'partner', tenants: 0, documents: 0 });
    expect(body.transactions.included).toBe(PARTNER_TRIAL_MAX_DOCUMENTS);
  });

  it('locks when the trial ends unpaid', async () => {
    await asPartner(new Date(context.clock.now().getTime() - DAY));
    const body = await subscription();
    expect(body.status).toBe('locked');
    expect(body.lockedReason).toBe('trial_ended');
  });

  it('starts to pay on request: the trial ends, its customers are charged from now', async () => {
    await asPartner(new Date(context.clock.now().getTime() + 10 * DAY));
    const customerId = (
      await Organization.create({
        razonSocial: 'Cliente',
        rnc: '131000050',
        plan: 'essential',
        address: ORGANIZATION_ADDRESS,
        partnerId: organizationId,
        externalRef: 'c1',
      })
    )._id;
    await Organization.updateOne(
      { _id: customerId },
      { 'contract.startedAt': new Date('2026-09-01T04:00:00Z') },
    );

    const res = await admin.post('/subscription/start-paying', {});
    expect(res.status).toBe(200);
    const body = subscriptionResponseSchema.parse(res.body).subscription;
    expect(body.status).toBe('active');
    expect(body.trialEndsAt).toBeUndefined();
    expect(body.partnerTrial).toBeUndefined();

    const customer = await Organization.findById(customerId);
    expect(customer!.contract!.startedAt.getTime()).toBeGreaterThan(
      new Date('2026-09-01T04:00:00Z').getTime(),
    );
    const audits = await runWithTenant(organizationId, () =>
      AuditEvent.find({ action: 'subscription.trial_ended' }),
    );
    expect(audits).toHaveLength(1);

    const again = await admin.post('/subscription/start-paying', {});
    expect(again.status).toBe(409);
  });

  it('is for a partner only', async () => {
    await Organization.updateOne({ _id: organizationId }, { plan: 'essential' });
    expect((await admin.post('/subscription/start-paying', {})).status).toBe(403);
  });
});
