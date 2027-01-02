import { customerResponseSchema, ECF_TYPE_RULES, ECF_TYPES } from '@billingsoft/shared';
import { pino } from 'pino';
import type { Types } from 'mongoose';
import { Organization } from '../src/modules/organizations/organization.model';
import { createCertificateCustody } from '../src/modules/certificates/certificateCustody';
import type { AppConfig, AppDependencies } from '../src/app';
import { buildTestApp } from './app';
import { dashboardUser, type DashboardUser } from './dashboard';
import { FakeDgii } from './fakeDgii';
import { createIssuer } from './fixtures';
import {
  BILLING_SETTINGS_KEY,
  BillingSettingsModel,
} from '../src/modules/billing/billingSettings.model';
import { PlanPrice } from '../src/modules/billing/planPrice.model';

/** The customer every billing Organization starts with. */
export const HOTEL = {
  name: 'Hotel Ejemplo, S.A.',
  rnc: '101000002',
  email: 'cuentas@hotel.example',
};

/**
 * The API as billing tests use it: DGII stood in for, and the clock at 22 October 2026, 10:05 in
 * Santo Domingo.
 */
export function billingTestApp(
  config: Partial<AppConfig> = {},
  dependencies: Partial<AppDependencies> = {},
) {
  const dgii = new FakeDgii();
  const { app, outbox, clock, dataKeys, documentEvents } = buildTestApp(
    { fetch: dgii.fetch, ...dependencies },
    config,
  );
  clock.advance(new Date('2026-10-22T14:05:09Z').getTime() - clock.now().getTime());
  dgii.now = clock.now;
  return { app, outbox, clock, dataKeys, dgii, documentEvents };
}

export type BillingTestApp = ReturnType<typeof billingTestApp>;

/**
 * A range of 100 numbers of every type, authorized for the Organization's current DGII environment
 * (DGII authorizes ranges per environment: one moved to another needs its own).
 */
export async function authorizeSequences(admin: DashboardUser) {
  for (const documentType of ECF_TYPES) {
    await admin.post('/sequences', {
      documentType,
      rangeStart: 1,
      rangeEnd: 100,
      ...(ECF_TYPE_RULES[documentType].sequenceExpires && { expiresOn: '2027-12-31' }),
    });
  }
}

/**
 * An Organization of RNC `rnc` that can sign, with a range of 100 numbers of every type, a user
 * who may do everything, and one customer, `HOTEL`.
 */
export async function billingOrganization(
  { app, clock, dataKeys, dgii }: BillingTestApp,
  rnc: string,
) {
  const custody = createCertificateCustody({
    dataKeys,
    logger: pino({ level: 'silent' }),
    now: clock.now,
  });
  const issuer = await createIssuer(custody, dgii, rnc);
  const admin = await dashboardUser(app, issuer.organizationId, ['billing.access']);
  await authorizeSequences(admin);
  const customer = await admin.post('/customers', HOTEL);
  return {
    ...issuer,
    admin,
    customerId: customerResponseSchema.parse(customer.body).customer.id,
  };
}

/**
 * A price list of its own, so a test about what is charged states its amounts and does not follow
 * the prices BillingSoft publishes.
 */
export async function setTestPrices() {
  await PlanPrice.insertMany([
    { plan: 'essential', monthlyPrice: 475 },
    { plan: 'pro', monthlyPrice: 800 },
    { plan: 'max', monthlyPrice: 1500 },
    { plan: 'business', monthlyPrice: 4500 },
    { plan: 'scale', monthlyPrice: 10_000 },
    { plan: 'partner', monthlyPrice: 1500 },
  ]);
}

/**
 * Billing is exempt from ITBIS until an operator says otherwise. Tests about what the tax does say
 * 18% first, and can still save settings of their own.
 */
export async function chargeItbis() {
  await BillingSettingsModel.updateOne(
    { key: BILLING_SETTINGS_KEY },
    { $set: { tax: 'itbis18' }, $setOnInsert: { key: BILLING_SETTINGS_KEY } },
    { upsert: true },
  );
}

/**
 * Moves back the day an Organization's plan started, and with it its cycle: a plan's transactions
 * are counted from that day to the same day a month later, so a test whose documents are issued in
 * October (the clock of `billingTestApp` is in October) starts its Organizations on 1 October.
 */
export async function startPlanOn(
  organizationId: Types.ObjectId,
  day = '2026-10-01',
): Promise<void> {
  const startedAt = new Date(`${day}T12:00:00Z`);
  await Organization.collection.updateOne(
    { _id: organizationId },
    { $set: { createdAt: startedAt } },
  );
  await Organization.collection.updateOne(
    { _id: organizationId, contract: { $exists: true } },
    { $set: { 'contract.startedAt': startedAt } },
  );
}
