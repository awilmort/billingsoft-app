import { customerResponseSchema, ECF_TYPE_RULES, ECF_TYPES } from '@billingsoft/shared';
import { pino } from 'pino';
import { createCertificateCustody } from '../src/modules/certificates/certificateCustody';
import { buildTestApp } from './app';
import { dashboardUser } from './dashboard';
import { FakeDgii } from './fakeDgii';
import { createIssuer } from './fixtures';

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
export function billingTestApp() {
  const dgii = new FakeDgii();
  const { app, outbox, clock, dataKeys, documentEvents } = buildTestApp({ fetch: dgii.fetch });
  clock.advance(new Date('2026-10-22T14:05:09Z').getTime() - clock.now().getTime());
  dgii.now = clock.now;
  return { app, outbox, clock, dataKeys, dgii, documentEvents };
}

export type BillingTestApp = ReturnType<typeof billingTestApp>;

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
  for (const documentType of ECF_TYPES) {
    await admin.post('/sequences', {
      documentType,
      rangeStart: 1,
      rangeEnd: 100,
      ...(ECF_TYPE_RULES[documentType].sequenceExpires && { expiresOn: '2027-12-31' }),
    });
  }
  const customer = await admin.post('/customers', HOTEL);
  return {
    ...issuer,
    admin,
    customerId: customerResponseSchema.parse(customer.body).customer.id,
  };
}
