import {
  dashboardSchema,
  issueDocumentResponseSchema,
  organizationSettingsResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, type BillingTestApp } from '../../../test/billing';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createOrganization } from '../../../test/fixtures';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AuditEvent } from '../audit/auditEvent.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import { Sequence } from '../sequences/sequence.model';

useTestDatabase();

let context: BillingTestApp;
let app: Express;
let organizationId: Types.ObjectId;
let admin: DashboardUser;
let customerId: string;

beforeEach(async () => {
  context = billingTestApp();
  ({ app } = context);
  ({ organizationId, admin, customerId } = await billingOrganization(context, '131000001'));
});

const line = {
  name: 'Suscripción',
  kind: 'service',
  quantity: '1',
  unitPrice: '2500',
  tax: 'itbis18',
};
const issue = async (type = '31') =>
  issueDocumentResponseSchema.parse(
    (
      await admin.post('/invoices', {
        type,
        customerId,
        incomeType: '01',
        payment: { type: 'cash' },
        lines: [line],
      })
    ).body,
  ).document;
const setStatus = (id: string, status: string) =>
  runWithTenant(organizationId, () => EcfDocument.updateOne({ _id: id }, { status }));

describe('PUT /api/organization: the defaults of a new invoice', () => {
  const settings = {
    razonSocial: 'BillingSoft, S.R.L.',
    address: 'Av. Abraham Lincoln 1, Santo Domingo',
    defaultTax: 'itbis18',
  };
  const courtesy = {
    kind: 'discount',
    description: 'Cortesía de la casa',
    tax: 'itbis18',
    mode: 'percent',
    value: '10',
  };

  it('keeps whether prices include ITBIS, the legal tip and the named fees, and audits them', async () => {
    const res = await admin.put('/organization', {
      ...settings,
      pricesIncludeTax: true,
      legalTip: true,
      fees: [courtesy],
    });

    expect(organizationSettingsResponseSchema.parse(res.body).organization).toMatchObject({
      pricesIncludeTax: true,
      legalTip: true,
      fees: [courtesy],
    });
    const stored = await Organization.findById(organizationId).lean();
    expect(stored).toMatchObject({ pricesIncludeTax: true, legalTip: true, fees: [courtesy] });
    const [event] = await runWithTenant(organizationId, () => AuditEvent.find().lean());
    expect(event!.details).toMatchObject({
      pricesIncludeTax: { to: true },
      legalTip: { to: true },
      fees: { from: [], to: [courtesy] },
    });
  });

  it('are off unless set: a request that leaves them out turns them off', async () => {
    await admin.put('/organization', { ...settings, legalTip: true, fees: [courtesy] });

    const res = await admin.put('/organization', settings);

    expect(organizationSettingsResponseSchema.parse(res.body).organization).toMatchObject({
      pricesIncludeTax: false,
      legalTip: false,
      fees: [],
    });
  });

  it('audits nothing when the fees are as they were', async () => {
    const body = { ...settings, fees: [courtesy] };
    await admin.put('/organization', body);
    await admin.put('/organization', body);

    expect(await runWithTenant(organizationId, () => AuditEvent.countDocuments())).toBe(1);
  });

  it('refuses a fee DGII could not state, and more fees than the limit', async () => {
    const invalid = (fee: object) => admin.put('/organization', { ...settings, fees: [fee] });

    expect((await invalid({ ...courtesy, description: '' })).status).toBe(400);
    expect((await invalid({ ...courtesy, value: '0' })).status).toBe(400);
    expect((await invalid({ ...courtesy, mode: 'half' })).status).toBe(400);
    const tooMany = await admin.put('/organization', {
      ...settings,
      fees: Array.from({ length: 21 }, () => courtesy),
    });
    expect(tooMany.status).toBe(400);
  });
});

describe('PUT /api/organization', () => {
  const settings = {
    razonSocial: 'BillingSoft, S.R.L.',
    tradeName: 'BillingSoft',
    address: 'Av. Abraham Lincoln 1, Santo Domingo',
    email: 'facturas@billingsoft.net',
    defaultTax: 'itbis16',
  };

  it('replaces the details, audits each change, and the next document states them', async () => {
    const res = await admin.put('/organization', settings);

    expect(organizationSettingsResponseSchema.parse(res.body).organization).toMatchObject(settings);
    const [event] = await runWithTenant(organizationId, () => AuditEvent.find().lean());
    expect(event).toMatchObject({
      action: 'organization.settings_updated',
      details: { tradeName: { to: 'BillingSoft' }, defaultTax: { from: 'itbis18', to: 'itbis16' } },
    });
    const { id } = await issue();
    const { xml } = (await runWithTenant(organizationId, () => EcfDocument.findById(id).lean()))!;
    expect(xml).toContain('<NombreComercial>BillingSoft</NombreComercial>');
    expect(xml).toContain('<CorreoEmisor>facturas@billingsoft.net</CorreoEmisor>');
    expect(xml).toContain(
      '<DireccionEmisor>Av. Abraham Lincoln 1, Santo Domingo</DireccionEmisor>',
    );
    expect(await dgiiXsdErrors('31', xml, { signed: true })).toEqual([]);
  });

  it('removes what is left blank, audits nothing when nothing changes, and keeps the RNC', async () => {
    await admin.put('/organization', settings);
    await admin.put('/organization', { ...settings, tradeName: '', email: '', rnc: '999999999' });
    await admin.put('/organization', { ...settings, tradeName: '', email: '', rnc: '999999999' });

    const stored = await Organization.findById(organizationId).lean();
    expect(stored).toMatchObject({ rnc: '131000001' });
    expect(stored!.tradeName).toBeUndefined();
    expect(await runWithTenant(organizationId, () => AuditEvent.countDocuments())).toBe(2);
  });

  it('refuses what DGII would, and anyone without billing.settings.manage', async () => {
    expect((await admin.put('/organization', { ...settings, address: '' })).status).toBe(400);
    const worker = await dashboardUser(app, organizationId, ['billing.invoices.manage']);
    expect((await worker.get('/organization')).status).toBe(403);
    expect((await worker.put('/organization', settings)).status).toBe(403);
  });

  it('changes only the active organization’s details', async () => {
    const other = await billingOrganization(context, '131000002');

    await admin.put('/organization', settings);

    const stored = await Organization.findById(other.organizationId).lean();
    expect(stored!.razonSocial).not.toBe(settings.razonSocial);
    expect(
      organizationSettingsResponseSchema.parse((await other.admin.get('/organization')).body)
        .organization.rnc,
    ).toBe('131000002');
  });
});

describe('GET /api/dashboard', () => {
  it('summarizes documents, sequences, certificate and approvals of the organization', async () => {
    const accepted = await issue();
    await setStatus(accepted.id, 'accepted');
    const rejected = await issue('32');
    await setStatus(rejected.id, 'rejected');
    await issue(); // in process
    await runWithTenant(organizationId, () =>
      Sequence.updateOne({ documentType: '31' }, { next: 96 }),
    );

    const body = dashboardSchema.parse((await admin.get('/dashboard')).body);

    expect(body.dgii.environment).toBeDefined();
    expect(body.documents).toMatchObject({ awaitingDgii: 1, rejected: 1 });
    expect(body.documents!.recent).toHaveLength(3);
    expect(body.documents!.attention.map((d) => d.status).sort()).toEqual([
      'in_process',
      'rejected',
    ]);
    expect(body.sequences!.find((s) => s.documentType === '31')).toMatchObject({
      remaining: 5,
      health: 'low',
      expiresOn: '2027-12-31',
    });
    expect(body.sequences!.find((s) => s.documentType === '32')).toMatchObject({ health: 'ok' });
    expect(body.certificate).toMatchObject({ state: 'valid' });
    expect(body.approvals).toEqual({ awaiting: 0 });
  });

  it('shows a production Organization only its real documents, not the certification’s', async () => {
    const certifying = await issue();
    await setStatus(certifying.id, 'rejected');
    const real = await issue('32');
    // (Raw, as retention forbids changing a document's environment.)
    await EcfDocument.collection.updateOne(
      { _id: new Types.ObjectId(real.id) },
      { $set: { environment: 'ecf', status: 'in_process' } },
    );

    // Certifying: everything counts.
    let body = dashboardSchema.parse((await admin.get('/dashboard')).body);
    expect(body.documents).toMatchObject({ rejected: 1, awaitingDgii: 1 });
    expect(body.documents!.recent).toHaveLength(2);

    // In production: a new environment.
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'ecf' });
    body = dashboardSchema.parse((await admin.get('/dashboard')).body);
    expect(body.documents).toMatchObject({ rejected: 0, awaitingDgii: 1 });
    expect(body.documents!.recent.map((d) => d.id)).toEqual([real.id]);
  });

  it('shows a section only to a role that may see what it summarizes', async () => {
    const viewer = await dashboardUser(app, organizationId, ['billing.invoices.view']);
    const nothing = await dashboardUser(app, organizationId, []);

    const body = dashboardSchema.parse((await viewer.get('/dashboard')).body);
    expect(Object.keys(body).sort()).toEqual(['contingencies', 'dgii', 'documents']);
    expect(Object.keys(dashboardSchema.parse((await nothing.get('/dashboard')).body))).toEqual([
      'dgii',
    ]);
  });

  it('never counts another organization’s documents', async () => {
    await issue();
    const other = await billingOrganization(context, '131000002');

    const body = dashboardSchema.parse((await other.admin.get('/dashboard')).body);

    expect(body.documents).toMatchObject({ recent: [], awaitingDgii: 0, rejected: 0 });
  });

  it('says when the organization has no certificate', async () => {
    const bare = await dashboardUser(app, await createOrganization('131000003'), [
      'billing.access',
    ]);

    const body = dashboardSchema.parse((await bare.get('/dashboard')).body);

    expect(body.certificate).toEqual({ state: 'none' });
    expect(body.sequences).toEqual([]);
  });
});
