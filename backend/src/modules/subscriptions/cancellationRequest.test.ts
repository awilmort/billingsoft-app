import { subscriptionResponseSchema } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { ORGANIZATION_ADDRESS } from '../../../test/fixtures';
import { AuditEvent } from '../audit/auditEvent.model';
import { BillingSettingsModel } from '../billing/billingSettings.model';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';

useTestDatabase();

const NOTIFY = 'finanzas@billingsoft.test';

describe('asking to cancel an Organization BillingSoft bills by hand', () => {
  let context: BillingTestApp;
  let organizationId: Types.ObjectId;
  let admin: DashboardUser;

  beforeEach(async () => {
    context = billingTestApp();
    ({ organizationId, admin } = await billingOrganization(context, '131000001'));
    await BillingSettingsModel.create({ notifyEmail: NOTIFY });
    await Organization.updateOne(
      { _id: organizationId },
      { plan: 'custom', email: 'cliente@example.com' },
    );
  });

  const subscription = async () =>
    subscriptionResponseSchema.parse((await admin.get('/subscription')).body).subscription;

  it('is kept, audited, shown, and told to the Organization and to the operators', async () => {
    const res = await admin.post('/subscription/cancellation-request', {});

    expect(res.status).toBe(204);
    expect((await subscription()).cancellationRequestedAt).toBeDefined();
    const audits = await runWithTenant(organizationId, () =>
      AuditEvent.find({ action: 'subscription.cancellation_requested' }),
    );
    expect(audits).toHaveLength(1);
    const to = context.outbox.messages.map((message) => message.to);
    expect(to).toContain('cliente@example.com');
    expect(to).toContain(NOTIFY);

    // Asking again changes nothing and tells nobody again.
    const count = context.outbox.messages.length;
    expect((await admin.post('/subscription/cancellation-request', {})).status).toBe(204);
    expect(context.outbox.messages).toHaveLength(count);
  });

  it('can be withdrawn', async () => {
    await admin.post('/subscription/cancellation-request', {});

    expect((await admin.delete('/subscription/cancellation-request')).status).toBe(204);

    expect((await subscription()).cancellationRequestedAt).toBeUndefined();
  });

  it('is not how an Organization that pays by card cancels', async () => {
    await Organization.updateOne({ _id: organizationId }, { plan: 'essential' });

    expect((await admin.post('/subscription/cancellation-request', {})).status).toBe(409);
  });

  it('is for the partner to do when the Organization is a partner’s customer', async () => {
    const customer = await Organization.create({
      razonSocial: 'Cliente',
      rnc: '131000077',
      plan: 'essential',
      address: ORGANIZATION_ADDRESS,
      partnerId: organizationId,
      externalRef: 'c1',
    });
    const user = await dashboardUser(context.app, customer._id, ['billing.subscription.manage']);

    expect((await user.post('/subscription/cancellation-request', {})).status).toBe(403);
  });
});
