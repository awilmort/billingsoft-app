import {
  chargeDetailResponseSchema,
  generateChargeResponseSchema,
  paymentListResponseSchema,
  paymentResponseSchema,
  type DocumentStatus,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TestClock, TestOutbox } from '../../../test/app';
import {
  authorizeSequences,
  billingOrganization,
  billingTestApp,
  chargeItbis,
} from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { operatorClient, type OperatorClient } from '../../../test/operator';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { BillingCharge } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import { createPayments } from './payments.service';
import { createIssuerResolver } from './issuer';

useTestDatabase();

const ISSUER_RNC = '131000099';
const TODAY = new Date('2026-11-13T15:00:00Z');

let app: Express;
let clock: TestClock;
let outbox: TestOutbox;
let operator: OperatorClient;
let issuerId: Types.ObjectId;
let customerId: Types.ObjectId;
let chargeId: string;

/** The document `id` of BillingSoft's own Organization, as stored. */
const documentOf = (id: string) => runWithTenant(issuerId, () => EcfDocument.findById(id).lean());

/** Sets the status DGII gave the e-CF `id`. */
const setStatus = (id: string, status: DocumentStatus) =>
  runWithTenant(issuerId, () => EcfDocument.updateOne({ _id: id }, { status }));

const pay = (amount: number, extra: Record<string, unknown> = {}, charge = chargeId) =>
  operator.post(`/billing/charges/${charge}/payments`, { amount, method: 'cash', ...extra });

const paid = async (amount: number, extra: Record<string, unknown> = {}) => {
  const res = await pay(amount, extra);
  expect(res.status).toBe(201);
  return paymentResponseSchema.parse(res.body);
};

beforeEach(async () => {
  const context = billingTestApp({ DGII_DIRECTORY_RNC: ISSUER_RNC });
  ({ app, clock, outbox } = context);
  clock.advance(TODAY.getTime() - clock.now().getTime());
  const issuer = await billingOrganization(context, ISSUER_RNC);
  issuerId = issuer.organizationId;
  // BillingSoft's own Organization is a production issuer.
  await Organization.updateOne({ _id: issuerId }, { ambiente: 'ecf', plan: 'partner' });
  await authorizeSequences(issuer.admin);
  operator = await operatorClient(app);
  await chargeItbis();

  const customer = await Organization.create({
    razonSocial: 'Hotel Ejemplo, S.R.L.',
    rnc: '131000301',
    plan: 'pro',
    address: 'Calle El Conde 1',
    email: 'hotel@example.com',
    // Billed by hand, in arrears: card customers pay in advance and have no monthly charge.
    billing: { manual: true },
  });
  customerId = customer._id;
  await Organization.collection.updateOne(
    { _id: customerId },
    {
      $set: {
        createdAt: new Date('2026-09-01T12:00:00Z'),
        'contract.startedAt': new Date('2026-09-01T12:00:00Z'),
      },
    },
  );
  const generated = await operator.post('/billing/charges/generate', {
    organizationId: String(customerId),
    period: '2026-10',
  });
  chargeId = generateChargeResponseSchema.parse(generated.body).charge!.id;
  outbox.messages.length = 0;
});

describe('recording a payment', () => {
  it('pays a charge in full, issues an E31 that totals it, and says so', async () => {
    const { payment, charge } = await paid(944, {
      reference: 'TRF-1',
      method: 'transfer',
      notes: 'Banco Popular',
    });

    expect(charge).toMatchObject({ status: 'paid', paidAmount: 944, balance: 0 });
    expect(payment).toMatchObject({
      amount: 944,
      method: 'transfer',
      reference: 'TRF-1',
      notes: 'Banco Popular',
      source: 'manual',
      status: 'recorded',
      recordedBy: operator.email,
    });
    expect(payment.ecfError).toBeUndefined();
    expect(payment.ecf!.encf).toMatch(/^E31\d{10}$/);

    const document = (await documentOf(payment.ecf!.documentId))!;
    expect(document).toMatchObject({
      documentType: '31',
      environment: 'ecf',
      buyerRnc: '131000301',
    });
    expect(document.xml).toContain('<RNCComprador>131000301</RNCComprador>');
    expect(document.xml).toContain(
      '<RazonSocialComprador>Hotel Ejemplo, S.R.L.</RazonSocialComprador>',
    );
    // The charge's line, itemized, and the e-CF totals what the charge does.
    expect(document.xml).toContain('Suscripción BillingSoft — plan Pro (octubre 2026)');
    expect(document.xml).toContain('<MontoTotal>944.00</MontoTotal>');
  });

  it('keeps it in the charge’s detail, with the charge as it stands', async () => {
    const { payment } = await paid(500, { reference: 'TRF-2', method: 'deposit' });

    const detail = chargeDetailResponseSchema.parse(
      (await operator.get(`/billing/charges/${chargeId}`)).body,
    );

    expect(detail.charge).toMatchObject({ status: 'partial', paidAmount: 500, balance: 444 });
    expect(detail.payments.map((p) => p.id)).toEqual([payment.id]);
  });

  it('settles a charge in parts: each payment issues an e-CF for what it received', async () => {
    const first = await paid(118);
    const second = await paid(826);

    expect(second.charge).toMatchObject({ status: 'paid', balance: 0 });
    const a = (await documentOf(first.payment.ecf!.documentId))!;
    const b = (await documentOf(second.payment.ecf!.documentId))!;
    expect(a.xml).toContain('Pago a cuenta COB-000001 — suscripción BillingSoft octubre 2026');
    expect(a.xml).toContain('<MontoTotal>118.00</MontoTotal>');
    expect(b.xml).toContain('<MontoTotal>826.00</MontoTotal>');
    expect(a.encf).not.toBe(b.encf);
  });

  it('takes a date for when the money arrived, and the reference its method needs', async () => {
    const { payment } = await paid(100, {
      paidAt: '2026-11-05T14:00:00.000Z',
      method: 'check',
      reference: 'CH-9',
    });

    expect(payment.paidAt).toBe('2026-11-05T14:00:00.000Z');
  });

  it.each([
    ['more than is owed', { amount: 944.01 }, 'amount'],
    ['no amount', { amount: 0 }, null],
    ['a negative amount', { amount: -5 }, null],
    ['more than two decimals', { amount: 10.001 }, null],
    ['a transfer without its reference', { method: 'transfer' }, 'reference'],
    ['a deposit without its reference', { method: 'deposit' }, 'reference'],
    ['a check without its reference', { method: 'check' }, 'reference'],
    ['a method that does not exist', { method: 'bitcoin' }, null],
    ['a date in the future', { paidAt: '2026-11-20T12:00:00.000Z' }, 'paidAt'],
    ['a date long ago', { paidAt: '2001-01-01T12:00:00.000Z' }, 'paidAt'],
    ['a field it does not have', { source: 'handypay' }, null],
  ])('refuses %s, recording nothing', async (_case, change, field) => {
    const res = await pay(100, change);

    expect(res.status).toBe(400);
    if (field) {
      expect(
        (res.body as { error: { fields?: Record<string, string> } }).error.fields,
      ).toHaveProperty(field);
    }
    expect(await BillingPayment.countDocuments()).toBe(0);
  });

  it('refuses a payment on a charge that is already paid, or void', async () => {
    await paid(944);
    expect((await pay(1)).status).toBe(409);

    const other = await Organization.create({
      razonSocial: 'Otro',
      rnc: '131000302',
      plan: 'pro',
      address: 'Calle 2',
      billing: { manual: true },
    });
    await Organization.collection.updateOne(
      { _id: other._id },
      {
        $set: {
          createdAt: new Date('2026-09-01T12:00:00Z'),
          'contract.startedAt': new Date('2026-09-01T12:00:00Z'),
        },
      },
    );
    const next = generateChargeResponseSchema.parse(
      (
        await operator.post('/billing/charges/generate', {
          organizationId: String(other._id),
          period: '2026-10',
        })
      ).body,
    ).charge!;
    await operator.post(`/billing/charges/${next.id}/void`, { reason: 'Se equivocó el plan' });
    expect((await pay(1, {}, next.id)).status).toBe(409);
  });

  it('answers 404 for a charge that does not exist', async () => {
    expect((await pay(1, {}, String(new Types.ObjectId()))).status).toBe(404);
    expect((await pay(1, {}, 'nope')).status).toBe(404);
  });

  it('records who, how much and for which charge, and the e-CF it issued', async () => {
    await paid(944);

    const [event] = await PlatformAuditEvent.find({ action: 'billing.payment_recorded' });
    expect(event).toMatchObject({
      actorId: operator.operatorId,
      organizationId: customerId,
      details: { charge: 'COB-000001', amount: 944, method: 'cash' },
    });
    expect((event!.details as { ecf: string }).ecf).toMatch(/^E31/);
  });

  it('keeps one payment when two arrive for the whole balance at once', async () => {
    const results = await Promise.all([pay(944), pay(944)]);

    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await BillingPayment.countDocuments({ status: 'recorded' })).toBe(1);
    expect((await BillingCharge.findById(chargeId))!).toMatchObject({
      paidAmount: 944,
      balance: 0,
      status: 'paid',
    });
  });

  it('is what HandyPay’s card collections call: the same service, with its own source and reference', async () => {
    const own = createPayments({
      logger: pino({ level: 'silent' }),
      now: clock.now,
      emailSender: outbox,
      appOrigin: 'http://app.test',
      issuer: createIssuerResolver({
        rnc: ISSUER_RNC,
        logger: pino({ level: 'silent' }),
        now: clock.now,
      }),
      invoicing: undefined as never,
    });
    // It cannot issue here (no issuing is wired), so the payment is recorded and waits.
    const { payment, charge } = await own.record(
      new Types.ObjectId(chargeId),
      { amount: 944, method: 'card', reference: 'pi_100' },
      'handypay',
      'handypay',
    );

    expect(payment).toMatchObject({
      source: 'handypay',
      recordedBy: 'handypay',
      method: 'card',
      status: 'recorded',
    });
    expect(charge).toMatchObject({ status: 'paid' });
    expect(payment.ecfError).toBeDefined();
  });
});

describe('when the e-CF cannot be issued', () => {
  const notReady = async (fields: Record<string, unknown>) =>
    Organization.updateOne({ _id: issuerId }, fields);

  it('keeps the payment, with the reason, and the charge counts it paid', async () => {
    await notReady({ ambiente: 'testecf' });

    const { payment, charge } = await paid(944);

    expect(charge).toMatchObject({ status: 'paid', balance: 0 });
    expect(payment.ecf).toBeUndefined();
    expect(payment.ecfError).toContain('producción');
  });

  it.each([
    [
      'its certificate is gone',
      async () =>
        Certificate.collection.updateMany(
          { organizationId: issuerId },
          { $set: { status: 'revoked' } },
        ),
      'certificado',
    ],
    ['it is deactivated', async () => notReady({ isActive: false }), 'desactivada'],
  ])('says why when %s', async (_why, change, word) => {
    await change();

    const { payment } = await paid(100);

    expect(payment.ecfError).toContain(word);
  });

  it('tells whoever the settings name, once', async () => {
    await operator.put('/billing/settings', {
      tax: 'itbis18',
      dueDays: 10,
      notifyEmail: 'contabilidad@billingsoft.net',
      paymentInstructions: '',
    });
    await notReady({ ambiente: 'testecf' });

    await paid(944);

    expect(outbox.messages.map((message) => [message.to, message.subject])).toEqual([
      ['contabilidad@billingsoft.net', 'No se pudo emitir un e-CF'],
    ]);
  });

  it('is issued again from the console once the issuer is ready, and the reason is cleared', async () => {
    await notReady({ ambiente: 'testecf' });
    const { payment } = await paid(944);
    await notReady({ ambiente: 'ecf' });

    const res = await operator.post(`/billing/payments/${payment.id}/ecf`);

    expect(res.status).toBe(200);
    const again = paymentResponseSchema.parse(res.body).payment;
    expect(again.ecf!.encf).toMatch(/^E31/);
    expect(again.ecfError).toBeUndefined();
  });

  it('issues one e-CF when asked twice at once: the payment is held while it is issued', async () => {
    await notReady({ ambiente: 'testecf' });
    const { payment } = await paid(944);
    await notReady({ ambiente: 'ecf' });

    await Promise.all([
      operator.post(`/billing/payments/${payment.id}/ecf`),
      operator.post(`/billing/payments/${payment.id}/ecf`),
    ]);

    expect(
      await runWithTenant(issuerId, () => EcfDocument.countDocuments({ documentType: '31' })),
    ).toBe(1);
  });

  it('is not issued twice for a payment that has one', async () => {
    const { payment } = await paid(944);

    expect((await operator.post(`/billing/payments/${payment.id}/ecf`)).status).toBe(409);
  });

  it('is issued again, under a new e-NCF, when DGII rejected it', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'rejected');

    const res = await operator.post(`/billing/payments/${payment.id}/ecf`);

    expect(res.status).toBe(200);
    const again = paymentResponseSchema.parse(res.body).payment;
    expect(again.ecf!.encf).not.toBe(payment.ecf!.encf);
    expect((await BillingPayment.findById(payment.id))!.ecfAttempt).toBe(2);
  });
});

describe('reversing a payment', () => {
  it('makes the charge payable again and cancels the e-CF with a credit note', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'accepted');

    const res = await operator.post(`/billing/payments/${payment.id}/reverse`, {
      reason: 'Transferencia devuelta',
    });

    expect(res.status).toBe(200);
    const body = paymentResponseSchema.parse(res.body);
    expect(body.payment).toMatchObject({
      status: 'reversed',
      reversal: { reason: 'Transferencia devuelta', by: operator.email },
    });
    expect(body.payment.reversal!.creditNote!.encf).toMatch(/^E34/);
    expect(body.charge).toMatchObject({ status: 'open', paidAmount: 0, balance: 944 });
    const note = await runWithTenant(issuerId, () =>
      EcfDocument.findOne({ documentType: '34' }).lean(),
    );
    expect(note!.xml).toContain('<MontoTotal>944.00</MontoTotal>');
    expect(note!.xml).toContain(payment.ecf!.encf);
    const [event] = await PlatformAuditEvent.find({ action: 'billing.payment_reversed' });
    expect(event!.details).toMatchObject({ amount: 944, reason: 'Transferencia devuelta' });
  });

  it('can then be paid again', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'accepted');
    await operator.post(`/billing/payments/${payment.id}/reverse`, {
      reason: 'Transferencia devuelta',
    });

    const again = await paid(944);

    expect(again.charge.status).toBe('paid');
    expect(again.payment.ecf!.encf).not.toBe(payment.ecf!.encf);
  });

  it('reverses a payment whose e-CF DGII is still deciding: BillingSoft allows a note on it', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'in_process');

    const res = await operator.post(`/billing/payments/${payment.id}/reverse`, {
      reason: 'Cobrado de más',
    });

    expect(res.status).toBe(200);
    expect(paymentResponseSchema.parse(res.body).payment.reversal!.creditNote!.encf).toMatch(
      /^E34/,
    );
  });

  it('waits for an e-CF that was never sent to DGII: a note modifies only a document DGII has taken', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'signed');

    const res = await operator.post(`/billing/payments/${payment.id}/reverse`, {
      reason: 'Cobrado de más',
    });

    expect(res.status).toBe(409);
    expect((await BillingPayment.findById(payment.id))!.status).toBe('recorded');
    expect(
      await runWithTenant(issuerId, () => EcfDocument.countDocuments({ documentType: '34' })),
    ).toBe(0);
  });

  it('needs no credit note for a payment without an e-CF, or whose e-CF DGII rejected', async () => {
    const { payment } = await paid(500);
    await setStatus(payment.ecf!.documentId, 'rejected');
    const bare = await BillingPayment.create({
      organizationId: customerId,
      chargeId,
      amount: 100,
      paidAt: clock.now(),
      method: 'cash',
      status: 'recorded',
    });

    const first = await operator.post(`/billing/payments/${payment.id}/reverse`, {
      reason: 'Era un duplicado',
    });
    const second = await operator.post(`/billing/payments/${String(bare._id)}/reverse`, {
      reason: 'Era un duplicado',
    });

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(paymentResponseSchema.parse(first.body).payment.reversal!.creditNote).toBeUndefined();
    expect(
      await runWithTenant(issuerId, () => EcfDocument.countDocuments({ documentType: '34' })),
    ).toBe(0);
  });

  it('refuses a payment already reversed, a reason that says nothing, and one that does not exist', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'rejected');

    expect(
      (await operator.post(`/billing/payments/${payment.id}/reverse`, { reason: 'x' })).status,
    ).toBe(400);
    await operator.post(`/billing/payments/${payment.id}/reverse`, { reason: 'Se pagó dos veces' });
    expect(
      (await operator.post(`/billing/payments/${payment.id}/reverse`, { reason: 'Otra vez más' }))
        .status,
    ).toBe(409);
    expect(
      (
        await operator.post(`/billing/payments/${String(new Types.ObjectId())}/reverse`, {
          reason: 'No existe',
        })
      ).status,
    ).toBe(404);
  });

  it('lets a charge be voided once its payments are reversed, and not before', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'rejected');

    expect(
      (await operator.post(`/billing/charges/${chargeId}/void`, { reason: 'Error en el plan' }))
        .status,
    ).toBe(409);
    await operator.post(`/billing/payments/${payment.id}/reverse`, { reason: 'Se pagó dos veces' });
    expect(
      (await operator.post(`/billing/charges/${chargeId}/void`, { reason: 'Error en el plan' }))
        .status,
    ).toBe(200);
  });
});

describe('the e-CF of a payment', () => {
  it('is downloaded as the PDF and the signed XML', async () => {
    const { payment } = await paid(944);

    const pdf = await operator
      .get(`/billing/payments/${payment.id}/ecf/pdf`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    const xml = await operator.get(`/billing/payments/${payment.id}/ecf/xml`);

    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(xml.status).toBe(200);
    expect(xml.headers['content-type']).toContain('xml');
    expect(xml.text).toContain(payment.ecf!.encf);
  });

  it('answers 404 for a payment that has none', async () => {
    await Organization.updateOne({ _id: issuerId }, { ambiente: 'testecf' });
    const { payment } = await paid(944);

    expect((await operator.get(`/billing/payments/${payment.id}/ecf/pdf`)).status).toBe(404);
    expect((await operator.get(`/billing/payments/${payment.id}/ecf/xml`)).status).toBe(404);
  });

  it('is emailed to the Organization, PDF and XML attached, once DGII has accepted it', async () => {
    const { payment } = await paid(944);

    expect((await operator.post(`/billing/payments/${payment.id}/ecf/email`)).status).toBe(409);
    await setStatus(payment.ecf!.documentId, 'accepted');
    const res = await operator.post(`/billing/payments/${payment.id}/ecf/email`);

    expect(res.status).toBe(200);
    expect(paymentResponseSchema.parse(res.body).payment.emailedAt).toBeDefined();
    const [message] = outbox.messages;
    expect(message).toMatchObject({
      to: 'hotel@example.com',
      subject: `Su comprobante fiscal ${payment.ecf!.encf}`,
    });
    expect(message!.attachments!.map((file) => file.filename)).toEqual([
      `${payment.ecf!.encf}.pdf`,
      `${payment.ecf!.encf}.xml`,
    ]);
    expect(message!.attachments![0]!.content.subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('the receipts job', () => {
  const run = () =>
    createPayments({
      logger: pino({ level: 'silent' }),
      now: clock.now,
      emailSender: outbox,
      appOrigin: 'http://app.test',
      issuer: createIssuerResolver({
        rnc: ISSUER_RNC,
        logger: pino({ level: 'silent' }),
        now: clock.now,
      }),
      invoicing: undefined as never,
    }).sendDueReceipts();

  it('emails each accepted e-CF once, and leaves the ones DGII has not decided', async () => {
    const accepted = await paid(100);
    const waiting = await paid(200);
    await setStatus(accepted.payment.ecf!.documentId, 'accepted');
    await setStatus(waiting.payment.ecf!.documentId, 'in_process');

    expect(await run()).toEqual({ sent: 1, rejected: 0 });
    expect(await run()).toEqual({ sent: 0, rejected: 0 });
    expect(outbox.messages).toHaveLength(1);
    expect((await BillingPayment.findById(accepted.payment.id))!.emailedAt).toBeDefined();
    expect((await BillingPayment.findById(waiting.payment.id))!.emailedAt).toBeUndefined();

    await setStatus(waiting.payment.ecf!.documentId, 'conditionally_accepted');
    expect(await run()).toEqual({ sent: 1, rejected: 0 });
  });

  it('tells whoever the settings name when DGII rejects an e-CF, once', async () => {
    await operator.put('/billing/settings', {
      tax: 'itbis18',
      dueDays: 10,
      notifyEmail: 'contabilidad@billingsoft.net',
      paymentInstructions: '',
    });
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'rejected');

    expect(await run()).toEqual({ sent: 0, rejected: 1 });
    expect(await run()).toEqual({ sent: 0, rejected: 0 });
    expect(outbox.messages.map((message) => [message.to, message.subject])).toEqual([
      ['contabilidad@billingsoft.net', 'La DGII rechazó un e-CF'],
    ]);
  });

  it('keeps trying an e-CF it could not send, rather than marking it sent', async () => {
    const { payment } = await paid(944);
    await setStatus(payment.ecf!.documentId, 'accepted');
    const failing = createPayments({
      logger: pino({ level: 'silent' }),
      now: clock.now,
      emailSender: { send: () => Promise.reject(new Error('Resend is down')) },
      appOrigin: 'http://app.test',
      issuer: createIssuerResolver({
        rnc: ISSUER_RNC,
        logger: pino({ level: 'silent' }),
        now: clock.now,
      }),
      invoicing: undefined as never,
    });

    expect(await failing.sendDueReceipts()).toEqual({ sent: 0, rejected: 0 });
    expect((await BillingPayment.findById(payment.id))!.emailedAt).toBeUndefined();
    expect(await run()).toEqual({ sent: 1, rejected: 0 });
  });
});

describe('listing payments', () => {
  it('lists them by date, with the Organization and charge, and filters by status and missing e-CF', async () => {
    const first = await paid(100);
    await Organization.updateOne({ _id: issuerId }, { ambiente: 'testecf' });
    const second = await paid(200);
    await Organization.updateOne({ _id: issuerId }, { ambiente: 'ecf' });
    await setStatus(first.payment.ecf!.documentId, 'rejected');
    await operator.post(`/billing/payments/${first.payment.id}/reverse`, {
      reason: 'Se pagó dos veces',
    });

    const all = paymentListResponseSchema.parse((await operator.get('/billing/payments')).body);
    const missing = paymentListResponseSchema.parse(
      (await operator.get('/billing/payments?ecf=missing')).body,
    );
    const reversed = paymentListResponseSchema.parse(
      (await operator.get('/billing/payments?status=reversed')).body,
    );

    expect(all).toMatchObject({ page: 1, pageSize: 25, total: 2 });
    expect(all.items[0]).toMatchObject({
      organization: { razonSocial: 'Hotel Ejemplo, S.R.L.' },
      charge: { number: 'COB-000001' },
    });
    expect(missing.items.map((payment) => payment.id)).toEqual([second.payment.id]);
    expect(reversed.items.map((payment) => payment.id)).toEqual([first.payment.id]);
  });

  it('tells the operator why DGII rejected an e-CF, in the payment itself', async () => {
    const rejected = await paid(200);
    await setStatus(rejected.payment.ecf!.documentId, 'rejected');
    // DGII's answer lives in the submission's record (raw: submissions are retained, never edited).
    await DgiiSubmission.collection.insertOne({
      documentId: new Types.ObjectId(rejected.payment.ecf!.documentId),
      organizationId: issuerId,
      environment: 'ecf',
      encf: rejected.payment.ecf!.encf,
      route: 'ecf',
      status: 'rejected',
      messages: [{ code: '1209', message: 'El RNC Emisor no tiene una postulación activa.' }],
      createdAt: new Date(),
    });

    const listed = paymentListResponseSchema.parse((await operator.get('/billing/payments')).body);

    expect(listed.items[0]!.ecf).toMatchObject({
      status: 'rejected',
      messages: [{ code: '1209', message: 'El RNC Emisor no tiene una postulación activa.' }],
    });
    // An accepted e-CF carries no reason.
    const accepted = await paid(100);
    await setStatus(accepted.payment.ecf!.documentId, 'accepted');
    const again = paymentListResponseSchema.parse((await operator.get('/billing/payments')).body);
    expect(again.items.find((p) => p.id === accepted.payment.id)!.ecf).not.toHaveProperty(
      'messages',
    );
  });

  it('shows the overview what needs attention: payments without an e-CF, and e-CF DGII rejected', async () => {
    await Organization.updateOne({ _id: issuerId }, { ambiente: 'testecf' });
    await paid(100);
    await Organization.updateOne({ _id: issuerId }, { ambiente: 'ecf' });
    const rejected = await paid(200);
    await setStatus(rejected.payment.ecf!.documentId, 'rejected');

    const overview = (await operator.get('/billing/overview')).body as {
      ecf: { notIssued: number; needAttention: number };
      collectedThisMonth: { amount: number; count: number };
      outstanding: { balance: number };
    };

    expect(overview.ecf).toEqual({ notIssued: 1, needAttention: 1 });
    expect(overview.collectedThisMonth).toEqual({ amount: 300, count: 2 });
    expect(overview.outstanding.balance).toBe(644);
  });
});
