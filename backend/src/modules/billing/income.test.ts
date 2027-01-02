import {
  createdApiKeyResponseSchema,
  generateChargeResponseSchema,
  incomePaymentListResponseSchema,
  ORGANIZATION_HEADER,
  paymentResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  authorizeSequences,
  billingOrganization,
  billingTestApp,
  chargeItbis,
  setTestPrices,
  type BillingTestApp,
} from '../../../test/billing';
import type { DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { runWithTenant } from '../../tenancy/tenantContext';
import { buildOpenApi } from '../api/openapi';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { WebhookDeliveryRecord } from '../webhooks/webhook.model';

useTestDatabase();

const OWN_RNC = '131000099';

let context: BillingTestApp;
let app: Express;
let operator: OperatorClient;
let ownId: Types.ObjectId;
let ownKey: string;
let ownAdmin: DashboardUser;
let customerId: string;
let chargeId: string;

const keyOf = async (admin: Awaited<ReturnType<typeof billingOrganization>>['admin']) =>
  createdApiKeyResponseSchema.parse((await admin.post('/api-keys', { name: 'Pilloto' })).body).key;

const read = (query: Record<string, string> = {}, key = ownKey) =>
  request(app).get('/v1/own/payments').query(query).set('Authorization', `Bearer ${key}`);

const payments = async (query: Record<string, string> = {}) =>
  incomePaymentListResponseSchema.parse((await read(query)).body).payments;

const pay = async (amount: number, extra: Record<string, unknown> = {}) => {
  const res = await operator.post(`/billing/charges/${chargeId}/payments`, {
    amount,
    method: 'cash',
    ...extra,
  });
  expect(res.status).toBe(201);
  return paymentResponseSchema.parse(res.body).payment;
};

beforeEach(async () => {
  await setTestPrices();
  context = billingTestApp({ DGII_DIRECTORY_RNC: OWN_RNC });
  ({ app } = context);
  context.clock.advance(new Date('2026-11-13T15:00:00Z').getTime() - context.clock.now().getTime());
  const own = await billingOrganization(context, OWN_RNC);
  ownId = own.organizationId;
  await Organization.updateOne({ _id: ownId }, { ambiente: 'ecf', plan: 'partner' });
  await authorizeSequences(own.admin);
  ownKey = await keyOf(own.admin);
  ownAdmin = own.admin;
  operator = await operatorClient(app);
  await chargeItbis();

  const customer = await Organization.create({
    razonSocial: 'Hotel Ejemplo, S.R.L.',
    rnc: '131000301',
    plan: 'pro',
    address: 'Calle El Conde 1',
    email: 'hotel@example.com',
    billing: { manual: true },
  });
  customerId = String(customer._id);
  const startedAt = new Date('2026-11-01T12:00:00Z');
  await Organization.collection.updateOne(
    { _id: customer._id },
    { $set: { createdAt: startedAt, 'contract.startedAt': startedAt } },
  );
  chargeId = generateChargeResponseSchema.parse(
    (await operator.post('/billing/charges/generate', { organizationId: customerId })).body,
  ).charge!.id;
});

describe('the income of the company behind BillingSoft', () => {
  it('says who paid, how, what for before ITBIS, and the e-CF it was invoiced with', async () => {
    const recorded = await pay(944, {
      method: 'transfer',
      reference: 'TRF-1',
      paidAt: '2026-11-10T14:00:00.000Z',
    });

    expect(await payments()).toEqual([
      {
        id: recorded.id,
        updatedAt: expect.any(String) as string,
        customer: {
          id: customerId,
          name: 'Hotel Ejemplo, S.R.L.',
          rnc: '131000301',
          email: 'hotel@example.com',
        },
        chargeNumber: 'COB-000001',
        amount: 944,
        paidAt: '2026-11-10T14:00:00.000Z',
        method: 'transfer',
        reference: 'TRF-1',
        lines: [
          {
            name: 'Suscripción BillingSoft — plan Pro (01/11/2026 al 30/11/2026)',
            quantity: 1,
            unitPrice: 800,
            tax: 'itbis18',
          },
        ],
        ecf: { documentId: recorded.ecf!.documentId, encf: recorded.ecf!.encf },
      },
    ]);
  });

  it('has a payment whose e-CF could not be issued, and the e-CF once it is', async () => {
    await Organization.updateOne({ _id: ownId }, { ambiente: 'testecf' });
    const recorded = await pay(118);
    const [waiting] = await payments();
    expect(waiting).toMatchObject({ id: recorded.id, amount: 118, lines: [{ unitPrice: 100 }] });
    expect(waiting!.ecf).toBeUndefined();

    await Organization.updateOne({ _id: ownId }, { ambiente: 'ecf' });
    await operator.post(`/billing/payments/${recorded.id}/ecf`, {});
    const [issued] = await payments({ since: waiting!.updatedAt });
    expect(issued!.ecf!.encf).toMatch(/^E31/);
  });

  it('says a payment was reversed, and the credit note that cancelled its e-CF', async () => {
    const recorded = await pay(944);
    await runWithTenant(ownId, () =>
      EcfDocument.updateOne({ _id: recorded.ecf!.documentId }, { status: 'accepted' }),
    );
    const reversed = await operator.post(`/billing/payments/${recorded.id}/reverse`, {
      reason: 'Se registró por error',
    });
    expect(reversed.status).toBe(200);

    const [payment] = await payments();
    expect(payment!.reversal).toMatchObject({ reason: 'Se registró por error' });
    expect(payment!.reversal!.creditNote!.encf).toMatch(/^E34/);
  });

  it('tells the company’s own webhook of a payment recorded and reversed, and nobody else’s', async () => {
    await ownAdmin.put('/webhook', { url: 'https://8.8.8.8/pilloto' });
    const other = await billingOrganization(context, '131000777');
    await other.admin.put('/webhook', { url: 'https://8.8.8.8/otro' });
    const heard = (organizationId: Types.ObjectId) =>
      runWithTenant(organizationId, async () =>
        (await WebhookDeliveryRecord.find({ type: 'own.payment_changed' }).lean()).map(
          (delivery) => (JSON.parse(delivery.body) as { data: unknown }).data,
        ),
      );

    await Organization.updateOne({ _id: ownId }, { ambiente: 'testecf' });
    const recorded = await pay(944);
    expect(await heard(ownId)).toEqual([{ paymentId: recorded.id }]);

    await operator.post(`/billing/payments/${recorded.id}/reverse`, {
      reason: 'Error de registro',
    });
    expect(await heard(ownId)).toEqual([{ paymentId: recorded.id }, { paymentId: recorded.id }]);
    expect(await heard(other.organizationId)).toEqual([]);
  });

  it('starts at the change it is asked for, that one included, oldest first', async () => {
    const first = await pay(100);
    const second = await pay(200);
    const all = await payments();

    expect(all.map((payment) => payment.id)).toEqual([first.id, second.id]);
    expect((await payments({ since: all[1]!.updatedAt })).map((p) => p.id)).toEqual([second.id]);
    expect((await read({ since: 'ayer' })).status).toBe(400);
  });

  it('is read by nobody else: not another partner, not for a customer, not without a key', async () => {
    await pay(944);
    const partner = await billingOrganization(context, '131000777');
    await Organization.updateOne({ _id: partner.organizationId }, { plan: 'partner' });
    expect((await read({}, await keyOf(partner.admin))).status).toBe(403);

    await Organization.collection.updateOne({ rnc: '131000301' }, { $set: { partnerId: ownId } });
    const acting = await read().set(ORGANIZATION_HEADER, customerId);
    expect(acting.status).toBe(403);
    expect((await request(app).get('/v1/own/payments')).status).toBe(401);
  });

  it('is not in the published documentation', () => {
    expect(JSON.stringify(buildOpenApi())).not.toMatch(/own\.payment|own\/payments/);
  });
});
