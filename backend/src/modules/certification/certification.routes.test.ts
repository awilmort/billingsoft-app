import {
  certificationStateSchema,
  setProgressSchema,
  signedFileResponseSchema,
  simulationProgressSchema,
} from '@billingsoft/shared';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { browserHeaders } from '../../../test/app';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { CONSUMER_ENCF, dataSetSheets, summaryRow } from '../../../test/certificationSets';
import { dashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createOrganization } from '../../../test/fixtures';
import { runWithTenant } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { xlsxOf } from '../../../test/xlsx';

useTestDatabase();

const RNC = '131000001';

/** An Organization that can sign, with a user who may do everything. */
async function setup() {
  const context = billingTestApp();
  const organization = await billingOrganization(context, RNC);
  return { ...context, ...organization };
}

const upload = (sheets: Parameters<typeof xlsxOf>[0]) => ({
  xlsx: Buffer.from(xlsxOf(sheets)).toString('base64'),
});

describe('GET /api/certification', () => {
  it('answers the Organization’s certification state, in the shared contract', async () => {
    const { admin } = await setup();

    const res = await admin.get('/certification');

    expect(res.status).toBe(200);
    expect(certificationStateSchema.parse(res.body)).toMatchObject({
      started: false,
      environment: 'testecf',
      certificateReady: true,
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is refused without the certification permission, and without a session', async () => {
    const { app, organizationId } = await setup();
    const clerk = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    expect((await clerk.get('/certification')).status).toBe(403);
    expect((await request(app).get('/api/certification').set(browserHeaders)).status).toBe(401);
  });

  it('is open to a role that has only the certification permission', async () => {
    const { app, organizationId } = await setup();
    const manager = await dashboardUser(app, organizationId, ['billing.certification.manage']);

    expect((await manager.get('/certification')).status).toBe(200);
  });
});

describe('the wizard’s actions', () => {
  it('starts the certification, and confirms and takes back a step', async () => {
    const { admin } = await setup();

    const started = await admin.post('/certification/start', { mode: 'guided' });
    expect(certificationStateSchema.parse(started.body)).toMatchObject({
      started: true,
      environment: 'certecf',
    });

    const confirmed = await admin.put('/certification/confirmations/ofv_ready', { done: true });
    expect(certificationStateSchema.parse(confirmed.body).stages[0]!.confirmations).toEqual([
      { key: 'ofv_ready', done: true },
    ]);
  });

  it('starts in the way chosen, rejects one that does not exist, and switches it', async () => {
    const { admin } = await setup();

    expect((await admin.post('/certification/start', { mode: 'inventado' })).status).toBe(400);
    expect((await admin.post('/certification/start')).status).toBe(400);
    const started = await admin.post('/certification/start', { mode: 'automated' });
    expect(certificationStateSchema.parse(started.body).mode).toBe('automated');

    const switched = await admin.put('/certification/mode', { mode: 'guided' });
    expect(certificationStateSchema.parse(switched.body).mode).toBe('guided');
  });

  it('keeps the portal password without ever answering it, and starts and pauses the automation', async () => {
    const { admin } = await setup();
    await admin.post('/certification/start', { mode: 'automated' });

    expect((await admin.post('/certification/automation/start')).status).toBe(409);
    expect((await admin.put('/certification/automation/password', { password: '' })).status).toBe(
      400,
    );
    const kept = await admin.put('/certification/automation/password', {
      password: 'Portal-Clave-1',
    });
    const withPassword = certificationStateSchema.parse(kept.body);
    expect(withPassword.hasPortalPassword).toBe(true);
    expect(withPassword.automation.phase).toBe('idle');
    expect(JSON.stringify(kept.body)).not.toContain('Portal-Clave-1');

    const started = certificationStateSchema.parse(
      (await admin.post('/certification/automation/start')).body,
    );
    expect(started.automation).toMatchObject({ phase: 'running', activity: 'starting' });

    const paused = certificationStateSchema.parse(
      (await admin.post('/certification/automation/pause')).body,
    );
    expect(paused.automation.phase).toBe('idle');
  });

  it('answers 409 to a confirmation before the start, and 404 to a step that does not exist', async () => {
    const { admin } = await setup();

    expect((await admin.put('/certification/confirmations/ofv_ready', { done: true })).status).toBe(
      409,
    );
    expect((await admin.put('/certification/confirmations/inventada', { done: true })).status).toBe(
      404,
    );
    expect((await admin.put('/certification/confirmations/ofv_ready', { done: 'si' })).status).toBe(
      400,
    );
  });

  it('marks a stage the Organization already completed, and answers 404 to one that does not exist', async () => {
    const { admin } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });

    const marked = await admin.put('/certification/stages/data_tests', { done: true });

    expect(
      certificationStateSchema
        .parse(marked.body)
        .stages.find(({ stage }) => stage === 'data_tests'),
    ).toMatchObject({ status: 'done', markedComplete: true });
    expect((await admin.put('/certification/stages/inventada', { done: true })).status).toBe(404);
    expect((await admin.put('/certification/stages/data_tests', { done: 'si' })).status).toBe(400);
  });

  it('signs a file DGII’s portal generated', async () => {
    const { admin, certificate } = await setup();

    const res = await admin.post('/certification/sign/application', {
      xml: `<Postulacion><RNCContribuyente>${RNC}</RNCContribuyente></Postulacion>`,
    });

    expect(res.status).toBe(200);
    const signed = signedFileResponseSchema.parse(res.body);
    expect(verifiesXmlSignature(signed.xml, certificate.certificateDer)).toBe(true);
    expect((await admin.post('/certification/sign/otra', { xml: '<a/>' })).status).toBe(404);
    expect((await admin.post('/certification/sign/application', { xml: '' })).status).toBe(400);
  });
});

describe('a data set’s journey', () => {
  it('is uploaded, sent step by step, and its consumer invoice downloaded', async () => {
    const { admin, certificate } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });

    const imported = await admin.post('/certification/sets/data', upload(dataSetSheets(RNC)));
    expect(imported.status).toBe(201);
    expect(setProgressSchema.parse(imported.body).phase).toBe('ready');

    let progress = setProgressSchema.parse(
      (await admin.post('/certification/sets/data/advance')).body,
    );
    while (progress.phase === 'sending') {
      progress = setProgressSchema.parse(
        (await admin.post('/certification/sets/data/advance')).body,
      );
    }
    expect(progress.phase).toBe('complete');

    const file = await admin.get(
      `/certification/sets/data/documents/consumer/${CONSUMER_ENCF}/xml`,
    );
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/xml');
    expect(file.headers['content-disposition']).toContain(`${RNC}${CONSUMER_ENCF}.xml`);
    expect(verifiesXmlSignature(file.text, certificate.certificateDer)).toBe(true);
  });

  it('accepts an upload bigger than the API’s ordinary body limit, and only there', async () => {
    const { admin } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });
    const sheets = dataSetSheets(RNC);
    // CasoPrueba is DGII's own label, which the converter ignores: random text makes the file big.
    sheets.ECF = sheets.ECF.map((row) => ({
      ...row,
      CasoPrueba: randomBytes(90_000).toString('base64'),
    }));
    const body = upload(sheets);
    expect(body.xlsx.length).toBeGreaterThan(100 * 1024);

    expect((await admin.post('/certification/sets/data', body)).status).toBe(201);
    const refused = await admin.post('/certification/sign/application', { xml: body.xlsx });
    expect(refused.status).toBe(413);
    expect((refused.body as { error: { message: string } }).error.message).toContain('demasiado');
  });

  it('answers 400 with the reason when the set is not usable, and 404 for a set that does not exist', async () => {
    const { admin } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });
    const sheets = dataSetSheets(RNC);
    sheets.RFCE = [{ ...summaryRow(RNC), MontoTotal: '1.00' }];

    const refused = await admin.post('/certification/sets/data', upload(sheets));

    expect(refused.status).toBe(400);
    expect((refused.body as { error: { message: string } }).error.message).toContain('MontoTotal');
    expect((await admin.post('/certification/sets/otro', upload(sheets))).status).toBe(404);
    expect((await admin.post('/certification/sets/data', { xlsx: '' })).status).toBe(400);
  });

  it('keeps each Organization’s sets to itself', async () => {
    const { admin, app } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });
    await admin.post('/certification/sets/data', upload(dataSetSheets(RNC)));
    const otherOrganization = await createOrganization('131000002');
    const other = await dashboardUser(app, otherOrganization, ['billing.access']);

    const state = certificationStateSchema.parse((await other.get('/certification')).body);

    expect(state.dataSet).toBeUndefined();
    expect(
      (await other.get(`/certification/sets/data/documents/consumer/${CONSUMER_ENCF}/xml`)).status,
    ).toBe(404);
  });
});

describe('POST /api/certification/simulation/advance', () => {
  it('issues the simulation step by step, in the shared contract', async () => {
    const { admin } = await setup();
    await admin.post('/certification/start', { mode: 'guided' });

    expect((await admin.post('/certification/simulation/advance', {})).status).toBe(400);

    const res = await admin.post('/certification/simulation/advance', { retry: true });

    expect(res.status).toBe(200);
    const progress = simulationProgressSchema.parse(res.body);
    expect(progress.phase).toBe('ready');
    expect(progress.requirements.find(({ id }) => id === '31')?.status).toBe('in_process');
  });
});

describe('GET /api/certification/documents/:id/pdf', () => {
  /** An Organization partway through the simulation, so it has a document issued to `certecf`. */
  async function inSimulation() {
    const context = await setup();
    await context.admin.post('/certification/start', { mode: 'guided' });
    await context.admin.post('/certification/simulation/advance', { retry: true });
    const document = await runWithTenant(context.organizationId, () =>
      EcfDocument.findOne({ environment: 'certecf' }),
    );
    return { ...context, documentId: String(document!._id) };
  }

  it('serves the printed representation of a simulation document to whoever may certify', async () => {
    const { app, organizationId, documentId } = await inSimulation();
    const certifier = await dashboardUser(app, organizationId, ['billing.certification.manage']);

    const res = await certifier.get(`/certification/documents/${documentId}/pdf`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
  });

  it('does not serve a document of another environment: certifying is not reading invoices', async () => {
    const { admin, app, organizationId, customerId } = await setup();
    const issued = await admin.post('/invoices', {
      type: '31',
      customerId,
      incomeType: '01',
      payment: { type: 'cash' },
      lines: [
        { name: 'Servicio', kind: 'service', quantity: '1', unitPrice: '100', tax: 'itbis18' },
      ],
    });
    const { id } = (issued.body as { document: { id: string } }).document;
    const certifier = await dashboardUser(app, organizationId, ['billing.certification.manage']);

    expect((await certifier.get(`/certification/documents/${id}/pdf`)).status).toBe(404);
    // The same document is still there for those who may read invoices.
    expect((await admin.get(`/documents/${id}/pdf`)).status).toBe(200);
  });

  it('answers 404 to an id that names nothing, and 403 to a role without the permission', async () => {
    const { app, organizationId, documentId } = await inSimulation();
    const certifier = await dashboardUser(app, organizationId, ['billing.certification.manage']);
    const reader = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    expect((await certifier.get('/certification/documents/nonsense/pdf')).status).toBe(404);
    expect(
      (await certifier.get('/certification/documents/65a000000000000000000000/pdf')).status,
    ).toBe(404);
    expect((await reader.get(`/certification/documents/${documentId}/pdf`)).status).toBe(403);
  });

  it('keeps each Organization’s documents to itself', async () => {
    const { app, documentId } = await inSimulation();
    const other = await createOrganization('131000009');
    const stranger = await dashboardUser(app, other, ['billing.certification.manage']);

    expect((await stranger.get(`/certification/documents/${documentId}/pdf`)).status).toBe(404);
  });
});
