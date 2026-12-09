import {
  apiErrorBodySchema,
  documentPreviewResponseSchema,
  documentResponseSchema,
  issueDocumentResponseSchema,
  type DocumentStatus,
  type EcfType,
  type IssueInvoiceRequest,
  type IssueNoteRequest,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TestClock } from '../../../test/app';
import { billingOrganization, billingTestApp, HOTEL } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import type { FakeDgii } from '../../../test/fakeDgii';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Sequence } from '../sequences/sequence.model';
import { EcfDocument } from './ecfDocument.model';

useTestDatabase();

let context: ReturnType<typeof billingTestApp>;
let app: Express;
let clock: TestClock;
let dgii: FakeDgii;
let organizationId: Types.ObjectId;
let user: DashboardUser;
let customerId: string;

beforeEach(async () => {
  context = billingTestApp();
  ({ app, clock, dgii } = context);
  ({ organizationId, admin: user, customerId } = await billingOrganization(context, '131000001'));
});

const line = (unitPrice: string) => ({
  name: 'Suscripción mensual BillingSoft',
  kind: 'service' as const,
  quantity: '1',
  unitPrice,
  tax: 'itbis18' as const,
});

/** Issues a document (by default a type 31 of DOP 2,950.00 to HOTEL) and sets its status. */
async function issued(status: DocumentStatus = 'accepted', request?: IssueInvoiceRequest) {
  const res = await user.post(
    '/invoices',
    request ?? {
      type: '31',
      customerId,
      incomeType: '01',
      payment: { type: 'cash' },
      lines: [line('2500')],
    },
  );
  const { document } = issueDocumentResponseSchema.parse(res.body);
  await runWithTenant(organizationId, () =>
    EcfDocument.updateOne({ _id: document.id }, { status }),
  );
  return document;
}

const creditNote = (changes: Partial<IssueNoteRequest> = {}): IssueNoteRequest => ({
  type: '34',
  modification: 'correctsAmounts',
  reason: 'Descuento acordado',
  incomeType: '01',
  payment: { type: 'cash' },
  lines: [line('1000')],
  ...changes,
});

const noteOn = (id: string, note: IssueNoteRequest = creditNote(), as = user) =>
  as.post(`/documents/${id}/notes`, note);

const detail = async (id: string) =>
  documentResponseSchema.parse((await user.get(`/documents/${id}`)).body).document;

const stored = (encf: string) =>
  runWithTenant(organizationId, () => EcfDocument.findOne({ encf }).lean());

const nextNumber = async (documentType: EcfType) =>
  (await runWithTenant(organizationId, () => Sequence.findOne({ documentType })))!.next;

describe('POST /api/documents/:id/notes', () => {
  it('issues a credit note on a document, to its buyer, and sends it to DGII', async () => {
    const original = await issued();

    const res = await noteOn(original.id);

    expect(res.status).toBe(201);
    const { document: note, dgiiError } = issueDocumentResponseSchema.parse(res.body);
    expect(dgiiError).toBeUndefined();
    expect(note).toMatchObject({
      type: '34',
      encf: 'E340000000001',
      issuedOn: '2026-10-22',
      buyerName: HOTEL.name,
      buyerRnc: HOTEL.rnc,
      referencedNcf: original.encf,
      referencedDocumentId: original.id,
      total: '1180.00',
      status: 'in_process',
    });
    const kept = await stored(note.encf);
    expect(dgii.callsTo('recepcion').at(-1)!.xml).toBe(kept!.xml);
    expect(String(kept!.customerId)).toBe(customerId);
    expect(await dgiiXsdErrors('34', kept!.xml, { signed: true })).toEqual([]);
    for (const shown of [
      '<IndicadorNotaCredito>0</IndicadorNotaCredito>',
      `<NCFModificado>${original.encf}</NCFModificado>`,
      '<FechaNCFModificado>22-10-2026</FechaNCFModificado>',
      '<CodigoModificacion>3</CodigoModificacion>',
      '<RazonModificacion>Descuento acordado</RazonModificacion>',
    ]) {
      expect(kept!.xml).toContain(shown);
    }

    expect(await detail(original.id)).toMatchObject({
      creditable: '1770.00',
      notes: [{ id: note.id, type: '34', encf: 'E340000000001', total: '1180.00' }],
    });
  });

  it('issues a debit note, which charges more and credits nothing', async () => {
    const original = await issued('conditionally_accepted');

    const res = await noteOn(
      original.id,
      creditNote({ type: '33', reason: '', lines: [line('5000')] }),
    );

    expect(res.status).toBe(201);
    const { document: note } = issueDocumentResponseSchema.parse(res.body);
    expect(note).toMatchObject({ type: '33', encf: 'E330000000001', total: '5900.00' });
    expect(await dgiiXsdErrors('33', (await stored(note.encf))!.xml, { signed: true })).toEqual([]);
    expect((await detail(original.id)).creditable).toBe('2950.00');
  });

  it('says a credit note crediting a document over 30 days old is one', async () => {
    const original = await issued();
    clock.advance(31 * 24 * 60 * 60 * 1000);
    // Past every session's 30-day limit: signed in again.
    const later = await dashboardUser(app, organizationId, ['billing.access']);

    const { document: note } = issueDocumentResponseSchema.parse(
      (await noteOn(original.id, creditNote(), later)).body,
    );

    const xml = (await stored(note.encf))!.xml;
    expect(xml).toContain('<IndicadorNotaCredito>1</IndicadorNotaCredito>');
    expect(xml).toContain('<FechaNCFModificado>22-10-2026</FechaNCFModificado>');
  });

  it('credits at most what is left of the document, consuming no e-NCF beyond it', async () => {
    const original = await issued();
    await noteOn(original.id); // DOP 1,180.00 of 2,950.00

    const res = await noteOn(original.id, creditNote({ lines: [line('1500.01')] }));

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toEqual({
      lines:
        'La nota acreditaría DOP 1,770.01, más de lo que queda por acreditar de este comprobante (DOP 1,770.00).',
    });
    expect(await nextNumber('34')).toBe(2);

    // Exactly what is left is creditable, and then nothing is.
    expect((await noteOn(original.id, creditNote({ lines: [line('1500')] }))).status).toBe(201);
    expect((await detail(original.id)).creditable).toBe('0.00');
    expect((await noteOn(original.id, creditNote({ lines: [line('0.01')] }))).status).toBe(400);
  });

  it('counts only credit notes in effect: a rejected one credits nothing', async () => {
    const original = await issued();
    const { document: note } = issueDocumentResponseSchema.parse((await noteOn(original.id)).body);
    await runWithTenant(organizationId, () =>
      EcfDocument.updateOne({ _id: note.id }, { status: 'rejected' }),
    );

    expect((await detail(original.id)).creditable).toBe('2950.00');
    expect((await noteOn(original.id, creditNote({ lines: [line('2500')] }))).status).toBe(201);
  });

  it.each([
    ['signed', 'Este comprobante todavía no se ha enviado a la DGII'],
    ['rejected', 'La DGII rechazó este comprobante'],
    ['annulled', 'El e-NCF de este comprobante fue anulado en la DGII'],
  ] as const)('refuses a note on a %s document', async (status, message) => {
    const original = await issued(status);

    const res = await noteOn(original.id);

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.message).toContain(message);
    expect(await nextNumber('34')).toBe(1);
  });

  it('names the document’s buyer as it was, whatever became of the customer', async () => {
    const original = await issued();
    await user.put(`/customers/${customerId}`, { name: 'Hotel Renombrado', rnc: '101000009' });
    await user.patch(`/customers/${customerId}`, { isActive: false });

    const { document: note } = issueDocumentResponseSchema.parse((await noteOn(original.id)).body);

    expect(note).toMatchObject({ buyerName: HOTEL.name, buyerRnc: HOTEL.rnc });
  });

  it('carries a foreign buyer’s identification, and no buyer for a document without one', async () => {
    const vendor = await user.post('/customers', {
      name: 'Example Software Inc.',
      foreignId: 'US-123456789',
    });
    const abroad = await issued('accepted', {
      type: '47',
      customerId: (vendor.body as { customer: { id: string } }).customer.id,
      payment: { type: 'cash' },
      lines: [{ ...line('10000'), tax: 'exempt', withholding: { isr: '2700' } }],
    });
    const expense = await issued('accepted', {
      type: '43',
      payment: { type: 'cash' },
      lines: [{ ...line('100'), tax: 'exempt' }],
    });
    const exempt = [{ ...line('100'), tax: 'exempt' as const }];

    const onAbroad = issueDocumentResponseSchema.parse(
      (await noteOn(abroad.id, creditNote({ lines: exempt }))).body,
    ).document;
    const onExpense = issueDocumentResponseSchema.parse(
      (await noteOn(expense.id, creditNote({ lines: exempt }))).body,
    ).document;

    expect(onAbroad).toMatchObject({
      buyerForeignId: 'US-123456789',
      buyerName: 'Example Software Inc.',
    });
    expect(onExpense.buyerName).toBeUndefined();
    for (const note of [onAbroad, onExpense]) {
      expect(await dgiiXsdErrors('34', (await stored(note.encf))!.xml, { signed: true })).toEqual(
        [],
      );
    }
  });

  it('validates the note against its type’s rules, in the user’s terms', async () => {
    const original = await issued();

    const res = await noteOn(
      original.id,
      creditNote({ incomeType: undefined, reason: 'x'.repeat(91) }),
    );

    expect(res.status).toBe(400);
    expect(Object.keys(apiErrorBodySchema.parse(res.body).error.fields!)).toEqual([
      'reason',
      'incomeType',
    ]);
  });
});

describe('permissions', () => {
  it('needs billing.invoices.manage, and billing.invoices.void to void a document', async () => {
    const original = await issued();
    const viewer = await dashboardUser(app, organizationId, ['billing.invoices.view']);
    const issuer = await dashboardUser(app, organizationId, [
      'billing.invoices.view',
      'billing.invoices.manage',
    ]);
    const voider = await dashboardUser(app, organizationId, [
      'billing.invoices.manage',
      'billing.invoices.void',
    ]);
    const voiding = creditNote({ modification: 'void', lines: [line('500')] });

    expect((await noteOn(original.id, creditNote(), viewer)).status).toBe(403);
    expect((await noteOn(original.id, voiding, issuer)).status).toBe(403);
    expect((await noteOn(original.id, creditNote({ lines: [line('500')] }), issuer)).status).toBe(
      201,
    );
    expect((await noteOn(original.id, voiding, voider)).status).toBe(201);
  });
});

describe('another Organization’s document', () => {
  it('cannot have a note issued on it: 404, as if unknown', async () => {
    const original = await issued();
    const other = (await billingOrganization(context, '131000002')).admin;

    const res = await noteOn(original.id, creditNote(), other);

    expect(res.status).toBe(404);
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments())).toBe(1);
  });
});

describe('a note on a document that charged the legal tip', () => {
  const food = (unitPrice: string, legalTip?: boolean) => ({
    ...line(unitPrice),
    name: 'Parrillada',
    kind: 'good' as const,
    ...(legalTip !== undefined && { legalTip }),
  });
  /** 1,000.00 + 180.00 ITBIS + 100.00 tip. */
  const dinner = (): IssueInvoiceRequest => ({
    type: '31',
    customerId,
    incomeType: '01',
    payment: { type: 'cash' },
    legalTip: true,
    lines: [food('1000')],
  });

  it('credits the tip with the lines, as part of what the document came to', async () => {
    const original = await issued('accepted', dinner());
    expect(original.total).toBe('1280.00');

    const res = await noteOn(original.id, creditNote({ legalTip: true, lines: [food('500')] }));

    expect(res.status).toBe(201);
    const { document: note } = issueDocumentResponseSchema.parse(res.body);
    // 500.00 + 90.00 ITBIS + 50.00 tip.
    expect(note.totals).toEqual({
      taxed: '500.00',
      itbis: '90.00',
      legalTip: '50.00',
      total: '640.00',
    });
    expect((await detail(original.id)).creditable).toBe('640.00');
    expect(await dgiiXsdErrors('34', (await stored(note.encf))!.xml, { signed: true })).toEqual([]);
  });

  it('refuses a note that credits more than is left once its tip counts', async () => {
    const original = await issued('accepted', dinner());

    // 1,100.00 + 198.00 + 110.00 is more than the 1,280.00 the document came to.
    const res = await noteOn(original.id, creditNote({ legalTip: true, lines: [food('1100')] }));

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['lines']);
    expect(await nextNumber('34')).toBe(1);
  });

  it('previews the note without issuing it, under the same limit', async () => {
    const original = await issued('accepted', dinner());

    const preview = await user.post(
      `/documents/${original.id}/notes/preview`,
      creditNote({ legalTip: true, lines: [food('500')] }),
    );

    expect(preview.status).toBe(200);
    expect(documentPreviewResponseSchema.parse(preview.body).preview.totals.total).toBe('640.00');
    expect(await nextNumber('34')).toBe(1);
    const tooMuch = await user.post(
      `/documents/${original.id}/notes/preview`,
      creditNote({ legalTip: true, lines: [food('1100')] }),
    );
    expect(tooMuch.status).toBe(400);
  });

  it('does not preview a note on a document no note can modify', async () => {
    const original = await issued('rejected');

    const res = await user.post(`/documents/${original.id}/notes/preview`, creditNote());

    expect(res.status).toBe(409);
  });
});
