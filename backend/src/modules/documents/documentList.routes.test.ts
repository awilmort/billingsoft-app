import {
  apiErrorBodySchema,
  customerResponseSchema,
  documentListResponseSchema,
  issueDocumentResponseSchema,
  type IssueInvoiceRequest,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TestClock } from '../../../test/app';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { Organization } from '../organizations/organization.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import { EcfDocument } from './ecfDocument.model';

useTestDatabase();

const DAY = 24 * 60 * 60 * 1000;

let context: ReturnType<typeof billingTestApp>;
let app: Express;
let clock: TestClock;
let organizationId: Types.ObjectId;
let user: DashboardUser;
let hotelId: string;
let anaId: string;

const line = (tax: 'itbis18' | 'exempt' = 'itbis18') => ({
  name: 'Suscripción mensual',
  kind: 'service' as const,
  quantity: '1',
  unitPrice: '2500',
  tax,
});

async function issue(request: IssueInvoiceRequest) {
  return issueDocumentResponseSchema.parse((await user.post('/invoices', request)).body).document;
}

// E310000000001 (22 Oct, to the hotel, accepted), E320000000001 (23 Oct, to Ana, accepted),
// E430000000001 (24 Oct, no customer, in process) and E340000000001 (24 Oct, a note on the first).
beforeEach(async () => {
  context = billingTestApp();
  ({ app, clock } = context);
  ({
    organizationId,
    admin: user,
    customerId: hotelId,
  } = await billingOrganization(context, '131000001'));
  anaId = customerResponseSchema.parse((await user.post('/customers', { name: 'Ana Pérez' })).body)
    .customer.id;

  const invoice = await issue({
    type: '31',
    customerId: hotelId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [line()],
  });
  await runWithTenant(organizationId, () =>
    EcfDocument.updateOne({ _id: invoice.id }, { status: 'accepted' }),
  );
  clock.advance(DAY);
  await issue({
    type: '32',
    customerId: anaId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [line()],
  });
  clock.advance(DAY);
  await issue({ type: '43', payment: { type: 'cash' }, lines: [line('exempt')] });
  await user.post(`/documents/${invoice.id}/notes`, {
    type: '34',
    modification: 'correctsAmounts',
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ ...line(), unitPrice: '1000' }],
  });
});

/** The e-NCFs the list answers for `query`, in its order. */
async function listed(query: string, as = user) {
  const res = await as.get(`/documents${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return documentListResponseSchema.parse(res.body).documents.map((document) => document.encf);
}

describe('GET /api/documents', () => {
  it('lists the documents newest first, a page at a time', async () => {
    const first = documentListResponseSchema.parse((await user.get('/documents')).body);
    const second = documentListResponseSchema.parse((await user.get('/documents?page=2')).body);

    expect(first.documents.map((d) => d.encf)).toEqual([
      'E340000000001',
      'E430000000001',
      'E320000000001',
      'E310000000001',
    ]);
    expect(first).toMatchObject({ page: 1, pageSize: 25, total: 4 });
    expect(first.documents[0]).toMatchObject({ referencedNcf: 'E310000000001' });
    expect(second).toMatchObject({ documents: [], page: 2, total: 4 });
  });

  it.each([
    ['?type=31', ['E310000000001']],
    ['?type=34', ['E340000000001']],
    ['?status=accepted', ['E320000000001', 'E310000000001']],
    ['?status=rejected', []],
    // A customer's documents include the notes on them.
    ['?customerId=HOTEL', ['E340000000001', 'E310000000001']],
    ['?customerId=ANA', ['E320000000001']],
    ['?from=2026-10-23', ['E340000000001', 'E430000000001', 'E320000000001']],
    ['?to=2026-10-23', ['E320000000001', 'E310000000001']],
    ['?from=2026-10-23&to=2026-10-23', ['E320000000001']],
    ['?q=E43', ['E430000000001']],
    ['?q=e3', ['E340000000001', 'E320000000001', 'E310000000001']],
    ['?q=0001', ['E340000000001', 'E430000000001', 'E320000000001', 'E310000000001']],
    ['?q=.*', []],
    [
      '?type=31&status=accepted&customerId=HOTEL&from=2026-10-22&to=2026-10-22&q=E31',
      ['E310000000001'],
    ],
    ['?type=32&customerId=HOTEL', []],
  ])('filters %s', async (query, encfs) => {
    const resolved = query.replace('HOTEL', hotelId).replace('ANA', anaId);

    expect(await listed(resolved)).toEqual(encfs);
    const { total } = documentListResponseSchema.parse(
      (await user.get(`/documents${resolved}`)).body,
    );
    expect(total).toBe(encfs.length);
  });

  it.each([
    ['?type=99', 'type'],
    ['?status=lost', 'status'],
    ['?customerId=not-an-id', 'customerId'],
    ['?from=22-10-2026', 'from'],
    ['?from=2026-10-24&to=2026-10-22', 'to'],
    ['?q=E3100000000011', 'q'],
  ])('refuses the malformed filter %s instead of ignoring it', async (query, field) => {
    for (const path of ['/documents', '/documents/export']) {
      const res = await user.get(`${path}${query}`);
      expect(res.status, path).toBe(400);
      expect(apiErrorBodySchema.parse(res.body).error.fields, path).toHaveProperty([field]);
    }
  });
});

describe('GET /api/documents/export', () => {
  it('answers every matching document as CSV, newest first, for whoever views them', async () => {
    const viewer = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    const res = await viewer.get('/documents/export');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="comprobantes.csv"');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.text.split('\r\n')).toEqual([
      '﻿e-NCF,Tipo,Tipo de comprobante,Fecha de emisión,Cliente,RNC o cédula,Identificación extranjera,e-NCF modificado,Total (DOP),Estado',
      'E340000000001,34,Nota de Crédito Electrónica,2026-10-24,"Hotel Ejemplo, S.A.",101000002,,E310000000001,1180.00,En proceso',
      'E430000000001,43,Gastos Menores Electrónico,2026-10-24,,,,,2500.00,En proceso',
      'E320000000001,32,Factura de Consumo Electrónica,2026-10-23,Ana Pérez,,,,2950.00,Aceptado',
      'E310000000001,31,Factura de Crédito Fiscal Electrónica,2026-10-22,"Hotel Ejemplo, S.A.",101000002,,,2950.00,Aceptado',
      '',
    ]);
  });

  it('exports exactly what the filters select', async () => {
    const res = await user.get(`/documents/export?customerId=${hotelId}&type=34`);

    const records = res.text.split('\r\n').slice(1, -1);
    expect(records.map((record) => record.split(',')[0])).toEqual(['E340000000001']);
  });

  it('never lets a spreadsheet run what a customer’s name says', async () => {
    const id = customerResponseSchema.parse(
      (await user.post('/customers', { name: '=HYPERLINK("http://x","y")', rnc: '101000005' }))
        .body,
    ).customer.id;
    await issue({
      type: '31',
      customerId: id,
      incomeType: '01',
      payment: { type: 'cash' },
      lines: [line()],
    });

    const res = await user.get('/documents/export?type=31');

    expect(res.text).toContain(`,"'=HYPERLINK(""http://x"",""y"")",101000005,`);
  });
});

describe('another Organization’s documents', () => {
  it('are never listed, matched or exported, whatever the filters', async () => {
    const other = (await billingOrganization(context, '131000002')).admin;

    for (const query of ['', '?type=31', `?customerId=${hotelId}`, '?q=E31', '?status=accepted']) {
      expect(await listed(query, other), query).toEqual([]);
      const csv = await other.get(`/documents/export${query}`);
      expect(csv.text.split('\r\n').slice(1), query).toEqual(['']);
    }
  });
});

describe('the certification’s documents, once the Organization is in production', () => {
  it('are out of the list and the export, and a real document is all that is left', async () => {
    const all = await listed('');
    expect(all).toHaveLength(4);
    const real = all[1]!; // not the note, whose row names the invoice it corrects
    // One of them is a real document (issued in production); the rest were issued while certifying.
    // (Raw, as retention forbids changing a document's environment.)
    await EcfDocument.collection.updateOne({ encf: real }, { $set: { environment: 'ecf' } });

    // Still being certified: everything it issued is the process.
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });
    expect(await listed('')).toHaveLength(4);

    // In production: a new environment, with only its real documents.
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'ecf' });
    expect(await listed('')).toEqual([real]);
    const exported = await user.get('/documents/export');
    expect(exported.text).toContain(real);
    for (const hidden of all.filter((encf) => encf !== real))
      expect(exported.text).not.toContain(hidden);

    // Nothing was deleted.
    expect(await runWithTenant(organizationId, () => EcfDocument.countDocuments({}))).toBe(4);
  });
});
