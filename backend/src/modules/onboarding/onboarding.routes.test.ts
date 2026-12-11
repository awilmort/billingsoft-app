import {
  issueDocumentResponseSchema,
  onboardingResponseSchema,
  platformOnboardingListResponseSchema,
  type OnboardingStep,
} from '@billingsoft/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHeaders } from '../../../test/app';
import {
  authorizeSequences,
  billingOrganization,
  billingTestApp,
  type BillingTestApp,
} from '../../../test/billing';
import { dashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createOperator, createOrganization, PASSWORD } from '../../../test/fixtures';
import { sessionCookie, sessionTokenFrom } from '../../../test/session';
import { runWithTenant } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Certification } from '../certification/certification.model';
import { Organization } from '../organizations/organization.model';

useTestDatabase();

let context: BillingTestApp;
let app: Express;

beforeEach(() => {
  context = billingTestApp();
  ({ app } = context);
});

const doneSteps = (steps: { step: OnboardingStep; done: boolean }[]) =>
  steps.filter((s) => s.done).map((s) => s.step);

const checklistOf = async (as: { get: (path: string) => request.Test }) =>
  onboardingResponseSchema.parse((await as.get('/onboarding')).body);

/** The Organization moves to DGII's production environment, where it needs its own ranges. */
async function moveToProduction(org: Awaited<ReturnType<typeof billingOrganization>>) {
  await Organization.updateOne({ _id: org.organizationId }, { ambiente: 'ecf' });
  await authorizeSequences(org.admin);
}

async function issueAccepted(org: Awaited<ReturnType<typeof billingOrganization>>): Promise<void> {
  const res = await org.admin.post('/invoices', {
    type: '31',
    customerId: org.customerId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [
      { name: 'Suscripción', kind: 'service', quantity: '1', unitPrice: '100', tax: 'itbis18' },
    ],
  });
  const { document } = issueDocumentResponseSchema.parse(res.body);
  await runWithTenant(org.organizationId, () =>
    EcfDocument.updateOne({ _id: document.id }, { status: 'accepted' }),
  );
}

describe('GET /api/onboarding', () => {
  it('starts with only the address a new Organization was provisioned with', async () => {
    const bare = await dashboardUser(app, await createOrganization('131000001'), [
      'billing.invoices.view',
    ]);

    const body = await checklistOf(bare);

    expect(doneSteps(body.steps)).toEqual(['profile']);
    expect(body.complete).toBe(false);
    expect(body.inProduction).toBe(false);
  });

  it('follows the Organization’s own records until it can issue in production and DGII has accepted a document', async () => {
    const org = await billingOrganization(context, '131000001');
    await moveToProduction(org);
    expect(doneSteps((await checklistOf(org.admin)).steps)).toEqual([
      'profile',
      'certificate',
      'sequences',
    ]);

    await issueAccepted(org);

    const body = await checklistOf(org.admin);
    expect(body).toMatchObject({ complete: true, inProduction: true });
    expect(doneSteps(body.steps)).toHaveLength(4);
    expect((await Organization.findById(org.organizationId))!.onboardingStatus).toBe('complete');
  });

  it('does not count the ranges and documents of the test and certification environments', async () => {
    const org = await billingOrganization(context, '131000001'); // ranges for the test environment
    await issueAccepted(org);
    await Organization.updateOne({ _id: org.organizationId }, { ambiente: 'certecf' });
    await authorizeSequences(org.admin);

    const body = await checklistOf(org.admin);

    expect(doneSteps(body.steps)).toEqual(['profile', 'certificate']);
    expect(body).toMatchObject({ complete: false, inProduction: false });
    expect((await Organization.findById(org.organizationId))!.onboardingStatus).toBe('pending');
  });

  it('does not count the documents of the certification once it is in production', async () => {
    const org = await billingOrganization(context, '131000001');
    await issueAccepted(org); // accepted in the test environment
    await moveToProduction(org);

    const body = await checklistOf(org.admin);

    expect(doneSteps(body.steps)).toEqual(['profile', 'certificate', 'sequences']);
    expect(body.complete).toBe(false);
  });

  it('takes an Organization marked complete while it certified back to pending', async () => {
    const org = await billingOrganization(context, '131000001');
    await Organization.updateOne(
      { _id: org.organizationId },
      { ambiente: 'certecf', onboardingStatus: 'complete' },
    );

    await checklistOf(org.admin);

    expect((await Organization.findById(org.organizationId))!.onboardingStatus).toBe('pending');
  });

  it('counts a missing address and an expired certificate as not done', async () => {
    const org = await billingOrganization(context, '131000001');
    await moveToProduction(org);
    await Organization.updateOne({ _id: org.organizationId }, { $unset: { address: 1 } });
    context.clock.advance(4_000 * 24 * 60 * 60 * 1000);
    const later = await dashboardUser(app, org.organizationId, ['billing.access']);

    // The ranges of types 32 and 34 never expire.
    expect(doneSteps((await checklistOf(later)).steps)).toEqual(['sequences']);
  });

  it('keeps Organizations apart: another’s certificate and documents count for nothing', async () => {
    const done = await billingOrganization(context, '131000001');
    await moveToProduction(done);
    await issueAccepted(done);
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.access',
    ]);

    expect(doneSteps((await checklistOf(other)).steps)).toEqual(['profile']);
  });
});

describe('GET /api/platform/onboarding', () => {
  it('lists active Organizations, the furthest from done first, naming each missing step', async () => {
    const finished = await billingOrganization(context, '131000001');
    await moveToProduction(finished);
    await issueAccepted(finished);
    await checklistOf(finished.admin); // marks it complete
    const ranges = await billingOrganization(context, '131000002');
    await moveToProduction(ranges); // certificate and ranges only
    await createOrganization('131000003'); // nothing
    const inactive = await createOrganization('131000004');
    await Organization.updateOne({ _id: inactive }, { isActive: false });
    await createOperator('ops@billingsoft.net');
    const login = await request(app)
      .post('/api/platform/auth/login')
      .set(adminHeaders)
      .send({ email: 'ops@billingsoft.net', password: PASSWORD });

    const res = await request(app)
      .get('/api/platform/onboarding')
      .set(adminHeaders)
      .set('Cookie', sessionCookie(sessionTokenFrom(login)!));

    const { organizations } = platformOnboardingListResponseSchema.parse(res.body);
    expect(organizations.map((o) => [o.rnc, doneSteps(o.steps).length, o.complete])).toEqual([
      ['131000003', 1, false],
      ['131000002', 3, false],
      ['131000001', 4, true],
    ]);
  });

  it('shows where DGII’s certification stands apart from the certificate file: a valid one is not a certified Organization', async () => {
    await billingOrganization(context, '131000001'); // a valid .p12, nothing else
    const certifying = await billingOrganization(context, '131000002');
    await runWithTenant(certifying.organizationId, async () => {
      await Certification.create({
        _id: certifying.organizationId,
        startedAt: new Date(),
        mode: 'automated',
        portalPassword: 'sealed',
        automation: { phase: 'waiting', portalStep: 3 },
      });
    });
    await Organization.updateOne({ _id: certifying.organizationId }, { ambiente: 'certecf' });
    const certified = await billingOrganization(context, '131000003');
    await Organization.updateOne({ _id: certified.organizationId }, { ambiente: 'ecf' });
    await createOperator('ops@billingsoft.net');
    const login = await request(app)
      .post('/api/platform/auth/login')
      .set(adminHeaders)
      .send({ email: 'ops@billingsoft.net', password: PASSWORD });

    const res = await request(app)
      .get('/api/platform/onboarding')
      .set(adminHeaders)
      .set('Cookie', sessionCookie(sessionTokenFrom(login)!));

    const { organizations } = platformOnboardingListResponseSchema.parse(res.body);
    const byRnc = new Map(organizations.map((o) => [o.rnc, o]));
    for (const rnc of ['131000001', '131000002', '131000003']) {
      expect(doneSteps(byRnc.get(rnc)!.steps)).toContain('certificate');
    }
    expect(byRnc.get('131000001')!.certification).toEqual({
      status: 'not_started',
    });
    expect(byRnc.get('131000002')!.certification).toMatchObject({
      status: 'in_progress',
      phase: 'waiting',
      stage: 'approval_tests',
    });
    expect(byRnc.get('131000003')!.certification).toEqual({ status: 'certified' });
  });

  it('is closed to a dashboard user', async () => {
    const user = await dashboardUser(app, await createOrganization('131000001'), [
      'billing.access',
    ]);

    expect((await user.get('/platform/onboarding')).status).not.toBe(200);
  });
});
