import { ECF_TYPES, SIMULATION_REQUIREMENTS } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import type { TestP12 } from '../../../test/certificates';
import {
  approvalRow,
  CONSUMER_ENCF,
  dataSetSheets,
  INVOICE_ENCF,
  summaryRow,
} from '../../../test/certificationSets';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer, createUser } from '../../../test/fixtures';
import { draftFor, issuingServices } from '../../../test/issuing';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { xlsxOf } from '../../../test/xlsx';
import { SWORN_DECLARATION_XML } from '../../../test/sworn-declaration';
import { dgiiDateTime } from '../ecf/ecfXml';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AppError } from '../../lib/errors';
import {
  createCertificateCustody,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { createContingencies } from '../contingency/contingency.service';
import { createDgiiClients } from '../dgii/clients';
import { EcfDocument } from '../documents/ecfDocument.model';
import { createInvoicing } from '../documents/invoicing.service';
import { createEcfSigning } from '../ecf/ecfSigning';
import { Organization } from '../organizations/organization.model';
import type { SequenceDocument } from '../sequences/sequences.service';
import { createTransmission } from '../transmission/transmission.service';
import { createCertification, type Certification } from './certification.service';
import { Certification as CertificationRecord, SetDocument } from './certification.model';
import { createSimulation } from './simulation';

useTestDatabase();

const RNC = '131000001';
const ACTOR = 'system:certification-test';
const logger = pino({ level: 'silent' });

let clock: TestClock;
let dgii: FakeDgii;
let custody: CertificateCustody;
let certification: Certification;
let issuing: ReturnType<typeof issuingServices>['issuing'];
let sequences: ReturnType<typeof issuingServices>['sequences'];
let organizationId: Types.ObjectId;
let certificate: TestP12;
let userId: Types.ObjectId;

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-28T20:00:00Z'));
  dgii = new FakeDgii();
  dgii.now = clock.now;
  custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  ({ organizationId, certificate } = await createIssuer(custody, dgii, RNC));
  userId = await createUser('admin@example.com');
  ({ issuing, sequences } = issuingServices(custody, logger, clock.now));
  const clients = createDgiiClients({ custody, now: clock.now, fetch: dgii.fetch });
  const transmission = createTransmission({ clients, logger, now: clock.now });
  const invoicing = createInvoicing({
    issuing,
    contingencies: createContingencies({ transmission, logger, now: clock.now }),
    transmission,
    logger,
    now: clock.now,
  });
  certification = createCertification({
    ecfSigning: createEcfSigning({ custody, now: clock.now }),
    custody,
    clients,
    sequences,
    simulation: createSimulation({ invoicing, transmission }),
    logger,
    now: clock.now,
  });
});

const inTenant = <T>(work: () => Promise<T>) => runWithTenant(organizationId, work);
const state = () => inTenant(() => certification.state());
const start = (mode: 'guided' | 'automated' = 'guided') =>
  inTenant(() => certification.start(mode));
const importSet = (set: 'data' | 'approvals', sheets: Record<string, never[] | object[]>) =>
  inTenant(() =>
    certification.importSet(set, xlsxOf(sheets as Parameters<typeof xlsxOf>[0]), ACTOR),
  );
const importData = (sheets = dataSetSheets(RNC)) => importSet('data', sheets);
const advance = (set: 'data' | 'approvals') => inTenant(() => certification.advance(set));

/** Sends a set until it stops, as the wizard does. */
async function sendAll(set: 'data' | 'approvals') {
  let progress = await advance(set);
  for (let calls = 0; progress.phase === 'sending' || progress.phase === 'ready'; calls++) {
    if (calls > 20) throw new Error('The set never finished');
    progress = await advance(set);
  }
  return progress;
}

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
};

describe('state, before the Organization starts', () => {
  it('offers the first stage, with what DGII’s forms ask for', async () => {
    const current = await state();

    expect(current).toMatchObject({
      started: false,
      environment: 'testecf',
      certificateReady: true,
      dataSet: undefined,
      approvalSet: undefined,
      forms: {
        softwareName: 'BillingSoft',
        softwareVersion: '1',
        receptionUrl: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
        approvalUrl: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
      },
    });
    expect(current.stages[0]).toMatchObject({ stage: 'requirements', status: 'current' });
    expect(current.stages.slice(1).every((stage) => stage.status === 'upcoming')).toBe(true);
    expect(current.simulation.phase).toBe('ready');
    expect(current.simulation.requirements.every(({ accepted }) => accepted === 0)).toBe(true);
  });

  it('says when the Organization cannot sign', async () => {
    await runWithTenant(organizationId, async () => {
      const { Certificate } = await import('../certificates/certificate.model');
      await Certificate.updateMany({}, { status: 'superseded' });
    });

    expect((await state()).certificateReady).toBe(false);
  });
});

describe('start', () => {
  it('moves the Organization to DGII’s certification environment, with numbers to issue from', async () => {
    await start();

    expect(await state()).toMatchObject({ started: true, environment: 'certecf' });
    const ranges = (await inTenant(() => sequences.list())) as { sequence: SequenceDocument }[];
    expect(ranges.map(({ sequence }) => sequence.documentType).toSorted()).toEqual(
      [...ECF_TYPES].toSorted(),
    );
    expect(ranges[0]!.sequence.rangeStart).toBe(1_000);
  });

  it('sets the expiry of the numbers it authorizes from the current date, never a fixed one', async () => {
    clock.advance(850 * 24 * 60 * 60 * 1000); // 2029-03-07

    await start();

    const ranges = (await inTenant(() => sequences.list())) as { sequence: SequenceDocument }[];
    const expiries = new Map(
      ranges.map(({ sequence }) => [sequence.documentType, sequence.expiresOn]),
    );
    expect(expiries.get('31')).toBe('2031-12-31');
    expect(expiries.get('32')).toBeUndefined();
  });

  it('does nothing the second time', async () => {
    await start();
    await start();

    expect(await inTenant(() => sequences.list())).toHaveLength(ECF_TYPES.length);
  });

  it('keeps the numbers the Organization already has in DGII’s certification environment', async () => {
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });
    await inTenant(() =>
      sequences.record({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 50,
        expiresOn: '2027-12-31',
      }),
    );

    await start();

    expect(await inTenant(() => sequences.list())).toHaveLength(ECF_TYPES.length);
  });

  it('does not count the numbers authorized in another environment', async () => {
    await inTenant(() =>
      sequences.record({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 50,
        expiresOn: '2027-12-31',
      }),
    );

    await start();

    const ranges = await inTenant(() => sequences.list());
    expect(ranges).toHaveLength(ECF_TYPES.length);
    expect(ranges.find(({ sequence }) => sequence.documentType === '31')!.sequence.rangeStart).toBe(
      1_000,
    );
  });
});

describe('the way of completing the certification', () => {
  it('is guided before the Organization chooses, with no automation', async () => {
    expect(await state()).toMatchObject({
      mode: 'guided',
      hasPortalPassword: false,
      automation: { phase: 'needs_password' },
    });
  });

  it.each(['guided', 'automated'] as const)(
    'starts in the %s way when it chooses it',
    async (mode) => {
      await start(mode);

      expect((await state()).mode).toBe(mode);
    },
  );

  it('keeps the way chosen when started again', async () => {
    await start('automated');
    await start('guided');

    expect((await state()).mode).toBe('automated');
  });

  it('switches the way, keeping what was already done', async () => {
    await start('guided');
    await inTenant(() => certification.confirm('ofv_ready', true, userId));

    await inTenant(() => certification.setMode('automated'));

    const current = await state();
    expect(current.mode).toBe('automated');
    expect(
      current.stages
        .find(({ stage }) => stage === 'requirements')!
        .confirmations.find(({ key }) => key === 'ofv_ready')!.done,
    ).toBe(true);
  });

  it('stops the automation when the Organization goes back to the wizard', async () => {
    await start('automated');
    await inTenant(() =>
      CertificationRecord.updateOne(
        {},
        { 'automation.phase': 'waiting', 'automation.nextRunAt': clock.now() },
      ),
    );

    await inTenant(() => certification.setMode('guided'));

    const stored = await inTenant(() => CertificationRecord.findOne());
    expect(stored!.automation.phase).toBe('idle');
  });

  it('cannot be switched before starting', async () => {
    const error = await rejection(inTenant(() => certification.setMode('automated')));

    expect(error.status).toBe(409);
  });
});

describe('confirm', () => {
  it('needs the certification started', async () => {
    const error = await rejection(inTenant(() => certification.confirm('ofv_ready', true, userId)));

    expect(error.status).toBe(409);
  });

  it('records what the Organization did in DGII’s portal, and takes it back', async () => {
    await start();

    await inTenant(() => certification.confirm('ofv_ready', true, userId));
    const confirmed = (await state()).stages[0]!;
    expect(confirmed).toMatchObject({ stage: 'requirements', status: 'done' });
    expect(confirmed.confirmations).toEqual([{ key: 'ofv_ready', done: true }]);
    expect((await state()).stages[1]).toMatchObject({ stage: 'application', status: 'current' });

    await inTenant(() => certification.confirm('ofv_ready', false, userId));
    expect((await state()).stages[0]).toMatchObject({ status: 'current' });
  });

  it('is not enough for the first stage without a certificate that can sign', async () => {
    await start();
    await inTenant(async () => {
      const { Certificate } = await import('../certificates/certificate.model');
      await Certificate.updateMany({}, { status: 'superseded' });
    });

    await inTenant(() => certification.confirm('ofv_ready', true, userId));

    expect((await state()).stages[0]).toMatchObject({ status: 'current' });
  });
});

describe('markStage', () => {
  const mark = (stage: Parameters<Certification['markStage']>[0], done = true) =>
    inTenant(() => certification.markStage(stage, done, userId));
  const stageOf = async (stage: string) =>
    (await state()).stages.find((candidate) => candidate.stage === stage)!;

  it('needs the certification started', async () => {
    const error = await rejection(mark('data_tests'));

    expect(error.status).toBe(409);
  });

  it('makes a stage done whatever BillingSoft can see of it, and moves the way on', async () => {
    await start();

    await mark('data_tests');

    expect(await stageOf('data_tests')).toMatchObject({ status: 'done', markedComplete: true });
    // The stages before it are still to do: it is the way on that has not moved past them.
    expect((await state()).stages.map(({ status }) => status).slice(0, 3)).toEqual([
      'current',
      'upcoming',
      'done',
    ]);
  });

  it('can be taken back', async () => {
    await start();
    await mark('data_tests');

    await mark('data_tests', false);

    expect(await stageOf('data_tests')).toMatchObject({
      status: 'upcoming',
      markedComplete: false,
    });
  });

  it('is said once, however often it is asked', async () => {
    await start();

    await mark('simulation');
    await mark('simulation');

    expect(await stageOf('simulation')).toMatchObject({ status: 'done' });
    const { Certification } = await import('./certification.model');
    const stored = await inTenant(() => Certification.findOne().lean());
    expect(stored?.completedStages).toHaveLength(1);
  });
});

describe('signFile', () => {
  const application = (rnc = RNC) =>
    `<?xml version="1.0" encoding="utf-8"?><Postulacion><Contribuyente><RNCContribuyente>${rnc}</RNCContribuyente></Contribuyente></Postulacion>`;
  const sign = (kind: 'application' | 'declaration', xml: string) =>
    inTenant(() => certification.signFile(kind, xml, ACTOR));

  it('signs the Organization’s application with its certificate', async () => {
    const signed = await sign('application', application());

    expect(signed.fileName).toBe('postulacion-firmada.xml');
    expect(signed.xml).toContain('<Signature');
    expect(verifiesXmlSignature(signed.xml, certificate.certificateDer)).toBe(true);
  });

  it('signs the sworn declaration as DGII generates it, which names nobody', async () => {
    const signed = await sign('declaration', SWORN_DECLARATION_XML);

    expect(signed.fileName).toBe('declaracion-jurada-firmada.xml');
    expect(signed.xml).toContain('<DetalleGeneral>Los CONTRIBUYENTES');
    expect(verifiesXmlSignature(signed.xml, certificate.certificateDer)).toBe(true);
  });

  it.each([
    ['a file of another taxpayer', application('101000002'), 'no es de la organización'],
    ['a file that is already signed', `${application()}<Signature xmlns="x"/>`, 'ya está firmado'],
  ])('refuses %s', async (_case, xml, message) => {
    const error = await rejection(sign('application', xml));

    expect(error.status).toBe(400);
    expect(error.message).toContain(message);
  });

  it.each([
    ['the application', application()],
    ['another document', '<?xml version="1.0"?><Otro><DeclaracionJurada/></Otro>'],
  ])('refuses %s as the sworn declaration', async (_case, xml) => {
    const error = await rejection(sign('declaration', xml));

    expect(error.status).toBe(400);
    expect(error.message).toContain('no es la declaración jurada');
  });

  it('refuses a declaration that is already signed', async () => {
    const error = await rejection(
      sign(
        'declaration',
        SWORN_DECLARATION_XML.replace(
          '</DeclaracionJurada>',
          '<Signature xmlns="x"/></DeclaracionJurada>',
        ),
      ),
    );

    expect(error.message).toContain('ya está firmado');
  });

  it('refuses what is not well-formed XML', async () => {
    const error = await rejection(
      sign('application', `<RNCContribuyente>${RNC}</RNCContribuyente><sin-cerrar>`),
    );

    expect(error.status).toBe(400);
    expect(error.message).toContain('XML');
  });

  it('records each signing in the Organization’s signing log, by the actor', async () => {
    await sign('application', application());

    const { SigningEvent } = await import('../certificates/signingEvent.model');
    const events = await inTenant(() => SigningEvent.find().lean());
    expect(events).toEqual([
      expect.objectContaining({ documentRef: 'postulacion', actor: ACTOR, outcome: 'signed' }),
    ]);
  });
});

describe('importSet, the data set', () => {
  beforeEach(() => start());

  it('builds, signs and keeps each document: the e-CFs, and the summary of the consumer invoice', async () => {
    const progress = await importData();

    expect(progress.phase).toBe('ready');
    expect(
      progress.documents.map(({ key, kind, type, status }) => [key, kind, type, status]),
    ).toEqual([
      [INVOICE_ENCF, 'ecf', '31', 'ready'],
      [CONSUMER_ENCF, 'consumer', '32', 'ready'],
      [CONSUMER_ENCF, 'rfce', '32', 'ready'],
    ]);
    const stored = await inTenant(() => SetDocument.find().lean());
    for (const document of stored) {
      expect(verifiesXmlSignature(document.xml, certificate.certificateDer)).toBe(true);
    }
    expect(stored.map((d) => d.fileName).toSorted()).toEqual([
      `${RNC}${INVOICE_ENCF}.xml`,
      `${RNC}${CONSUMER_ENCF}.xml`,
      `${RNC}${CONSUMER_ENCF}.xml`,
    ]);
  });

  it('refuses a set that is for another taxpayer, without signing anything', async () => {
    const error = await rejection(importData(dataSetSheets('101000002')));

    expect(error.status).toBe(400);
    expect(error.message).toContain('101000002');
    expect(await inTenant(() => SetDocument.countDocuments())).toBe(0);
  });

  it('refuses a summary that differs from the one DGII says, naming the difference', async () => {
    const sheets = dataSetSheets(RNC);
    sheets.RFCE = [{ ...summaryRow(RNC), MontoTotal: '99999.00' }];

    const error = await rejection(importData(sheets));

    expect(error.message).toContain('no coincide con el de la DGII');
    expect(error.message).toContain('MontoTotal');
    expect(await inTenant(() => SetDocument.countDocuments())).toBe(0);
  });

  it('refuses a summary of an e-CF the set does not have', async () => {
    const sheets = dataSetSheets(RNC);
    sheets.RFCE = [{ ...summaryRow(RNC), ENCF: 'E320000000099' }];

    const error = await rejection(importData(sheets));

    expect(error.message).toContain('E320000000099');
  });

  it('refuses a file that is not an Excel workbook, and one without the sheets', async () => {
    const notExcel = await rejection(
      inTenant(() => certification.importSet('data', Buffer.from('hola'), ACTOR)),
    );
    const noSheets = await rejection(importData({ ECF: [] } as never));

    expect(notExcel.message).toContain('Excel');
    expect(noSheets.message).toContain('ECF');
  });

  it('refuses a column the schema has no place for, naming it', async () => {
    const sheets = dataSetSheets(RNC);
    sheets.ECF = [{ ...sheets.ECF[0]!, ColumnaInventada: 'x' }, sheets.ECF[1]!];

    const error = await rejection(importData(sheets));

    expect(error.message).toContain('ColumnaInventada');
  });

  it('replaces a set nothing was sent from', async () => {
    await importData();
    await importData();

    expect(await inTenant(() => SetDocument.countDocuments())).toBe(3);
  });

  it('needs the certification started', async () => {
    const other = await createIssuer(custody, dgii, '131000002');

    const error = await rejection(
      runWithTenant(other.organizationId, () =>
        certification.importSet('data', xlsxOf(dataSetSheets('131000002')), ACTOR),
      ),
    );

    expect(error.status).toBe(409);
  });
});

describe('advance, sending the data set', () => {
  beforeEach(async () => {
    await start();
    await importData();
  });

  it('sends the e-CF, polls it, then sends the summary, one step per call', async () => {
    const steps = [await advance('data')];
    expect(steps[0]!.documents.map((d) => [d.kind, d.status])).toEqual([
      ['ecf', 'in_process'],
      ['consumer', 'ready'],
      ['rfce', 'ready'],
    ]);

    steps.push(await advance('data'));
    expect(steps[1]!.documents[0]!.status).toBe('accepted');

    steps.push(await advance('data'));
    expect(steps[2]).toMatchObject({ phase: 'complete' });
    expect(steps[2]!.documents.map(({ kind, status }) => [kind, status])).toEqual([
      ['ecf', 'accepted'],
      ['consumer', 'ready'],
      ['rfce', 'accepted'],
    ]);
    expect(dgii.calls.filter((c) => c.service !== 'autenticacion').map((c) => c.service)).toEqual([
      'recepcion',
      'consultaresultado',
      'recepcionfc',
    ]);
    expect(dgii.callsTo('recepcion')[0]!.environment).toBe('certecf');
  });

  it('stops at a rejection, keeping DGII’s reasons, and then allows a new set', async () => {
    dgii.rfceAnswer = {
      codigo: 2,
      estado: 'Rechazado',
      mensajes: [{ codigo: 102, valor: 'RNC comprador no existe' }],
      secuenciaUtilizada: true,
    };

    const progress = await sendAll('data');

    expect(progress.phase).toBe('blocked');
    expect(progress.documents.find((d) => d.kind === 'rfce')).toMatchObject({
      status: 'rejected',
      messages: ['102 RNC comprador no existe'],
    });
    const callsBefore = dgii.calls.length;
    expect((await advance('data')).phase).toBe('blocked');
    expect(dgii.calls).toHaveLength(callsBefore);

    const fresh = await importData();
    expect(fresh.phase).toBe('ready');
  });

  it('refuses a new set while this one is being sent', async () => {
    await advance('data');

    const error = await rejection(importData());

    expect(error.status).toBe(409);
    expect(error.message).toContain('en curso');
  });

  it('does not send one document twice when two calls arrive together', async () => {
    await Promise.all([advance('data'), advance('data')]);

    expect(dgii.callsTo('recepcion')).toHaveLength(1);
  });

  it('puts the document back to be sent when DGII refuses the call itself', async () => {
    dgii.refuseNext = { service: 'recepcion', status: 400, body: 'Token inválido' };

    const error = await rejection(advance('data'));

    expect(error.status).toBe(502);
    expect(error.code).toBe('DGII_ERROR');
    const stored = await inTenant(() => SetDocument.findOne({ kind: 'ecf' }));
    expect(stored?.status).toBe('ready');
  });

  it('refuses to send before the set is imported, or outside DGII’s certification environment', async () => {
    const none = await rejection(advance('approvals'));
    expect(none.status).toBe(409);

    await inTenant(() => Organization.updateOne({ _id: organizationId }, { ambiente: 'testecf' }));
    const elsewhere = await rejection(advance('data'));
    expect(elsewhere.message).toContain('certificación');
  });

  it('gives a signed consumer invoice to upload in DGII’s portal', async () => {
    const file = await inTenant(() =>
      certification.documentFile('data', CONSUMER_ENCF, 'consumer'),
    );

    expect(file.fileName).toBe(`${RNC}${CONSUMER_ENCF}.xml`);
    expect(verifiesXmlSignature(file.xml, certificate.certificateDer)).toBe(true);
    const missing = await rejection(
      inTenant(() => certification.documentFile('data', 'E310000000099', 'ecf')),
    );
    expect(missing.status).toBe(404);
  });
});

describe('the approvals set', () => {
  beforeEach(() => start());

  it('is imported, signed and sent to DGII’s commercial approval service', async () => {
    const progress = await importSet('approvals', { ACECF: [approvalRow(RNC)] });
    expect(progress.documents).toEqual([
      { key: INVOICE_ENCF, kind: 'acecf', type: '31', status: 'ready', messages: [] },
    ]);

    const sent = await advance('approvals');

    expect(sent.phase).toBe('complete');
    const [call] = dgii.callsTo('aprobacioncomercial');
    expect(call).toMatchObject({ environment: 'certecf', fileName: `${RNC}${INVOICE_ENCF}.xml` });
    expect(verifiesXmlSignature(call!.xml!, certificate.certificateDer)).toBe(true);
  });

  it('approves at the time of the import a row that does not say when', async () => {
    await importSet('approvals', {
      ACECF: [{ ...approvalRow(RNC), FechaHoraAprobacionComercial: '' }],
    });

    await advance('approvals');

    const [call] = dgii.callsTo('aprobacioncomercial');
    expect(call!.xml).toContain(
      `<FechaHoraAprobacionComercial>${dgiiDateTime(clock.now())}</FechaHoraAprobacionComercial>`,
    );
  });

  it('keeps the time of the approval a row says', async () => {
    await importSet('approvals', { ACECF: [approvalRow(RNC)] });

    await advance('approvals');

    expect(dgii.callsTo('aprobacioncomercial')[0]!.xml).toContain(
      '<FechaHoraAprobacionComercial>28-10-2026 20:00:00</FechaHoraAprobacionComercial>',
    );
  });

  it('keeps DGII’s refusal of an approval', async () => {
    await importSet('approvals', { ACECF: [approvalRow(RNC)] });
    dgii.approvalAnswer = { mensaje: ['No se encontró la factura'], estado: '2', codigo: '2' };

    const progress = await advance('approvals');

    expect(progress.phase).toBe('blocked');
    expect(progress.documents[0]).toMatchObject({
      status: 'rejected',
      messages: ['No se encontró la factura'],
    });
  });

  it('refuses two approvals of one e-CF', async () => {
    const error = await rejection(
      importSet('approvals', { ACECF: [approvalRow(RNC), approvalRow(RNC)] }),
    );

    expect(error.message).toContain(INVOICE_ENCF);
  });
});

describe('advanceSimulation', () => {
  beforeEach(async () => {
    await start();
  });

  const advanceSimulation = (retry = false) =>
    inTenant(() => certification.advanceSimulation(retry, ACTOR));

  /** Generates the simulation until it stops, as the wizard does, and the phases it went through. */
  async function generateAll(retry = false) {
    let progress = await advanceSimulation(retry);
    const phases = [progress.phase];
    for (let calls = 0; progress.phase === 'ready' || progress.phase === 'waiting'; calls++) {
      if (calls > 100) throw new Error('The simulation never finished');
      progress = await advanceSimulation();
      phases.push(progress.phase);
    }
    return { progress, phases };
  }

  const rejectSummaries = () => {
    dgii.rfceAnswer = {
      codigo: 2,
      estado: 'Rechazado',
      mensajes: [{ codigo: 102, valor: 'RNC comprador no existe' }],
      secuenciaUtilizada: true,
    };
  };

  it('issues every kind DGII asks for, until DGII accepted them all', async () => {
    const { progress, phases } = await generateAll();

    expect(progress.phase).toBe('complete');
    expect(progress.requirements.every(({ status }) => status === 'complete')).toBe(true);
    expect(phases).toContain('waiting');
    const documents = await inTenant(() => EcfDocument.find().sort({ createdAt: 1, _id: 1 }));
    // Exactly what DGII asks for: nothing issued again while DGII was validating it.
    expect(documents).toHaveLength(
      SIMULATION_REQUIREMENTS.reduce((sum, { required }) => sum + required, 0),
    );
    expect(
      documents.every(
        ({ environment, issuedOn, issuedBy }) =>
          environment === 'certecf' && issuedOn === '2026-10-28' && issuedBy === ACTOR,
      ),
    ).toBe(true);
    // Where DGII wants the buyer's RNC, the buyer is the Organization itself.
    for (const type of ['31', '41', '44', '45', '46'] as const) {
      const { required } = SIMULATION_REQUIREMENTS.find(({ id }) => id === type)!;
      const buyers = documents.filter((d) => d.documentType === type).map((d) => d.buyerRnc);
      expect(buyers, type).toEqual(Array(required).fill(RNC));
    }
    // The notes modify the invoices DGII accepted.
    const invoices = documents.filter((d) => d.documentType === '31').map((d) => d.encf);
    const notes = documents.filter((d) => d.documentType === '33' || d.documentType === '34');
    expect(notes).toHaveLength(3);
    expect(notes.every(({ referencedNcf }) => invoices.includes(referencedNcf!))).toBe(true);
    expect((await state()).stages.find(({ stage }) => stage === 'simulation')?.status).toBe('done');
  });

  it('issues the consumer invoices as DGII asks: large ones naming the buyer, small ones anonymous with a summary', async () => {
    await generateAll();

    const consumer = await inTenant(() => EcfDocument.find({ documentType: '32' }));
    const large = consumer.filter(({ summaryXml }) => !summaryXml);
    const small = consumer.filter(({ summaryXml }) => !!summaryXml);
    expect(large.map((d) => d.buyerRnc)).toEqual([RNC, RNC]);
    expect(small).toHaveLength(4);
    expect(small.every((d) => d.buyerRnc === undefined && d.buyerName === undefined)).toBe(true);
  });

  it('stops a kind DGII rejects, with DGII’s reasons, and tries it again only when asked', async () => {
    rejectSummaries();

    const { progress } = await generateAll();

    expect(progress.phase).toBe('blocked');
    expect(progress.requirements.find(({ id }) => id === '32_summary')).toMatchObject({
      status: 'rejected',
      accepted: 0,
      messages: ['102 RNC comprador no existe'],
    });
    expect(
      progress.requirements
        .filter(({ id }) => id !== '32_summary')
        .every(({ status }) => status === 'complete'),
    ).toBe(true);
    expect((await advanceSimulation()).phase).toBe('blocked');
    expect(dgii.callsTo('recepcionfc')).toHaveLength(1);

    dgii.rfceAnswer = { codigo: 1, estado: 'Aceptado', mensajes: [], secuenciaUtilizada: true };
    const retried = await generateAll(true);

    expect(retried.progress.phase).toBe('complete');
    expect(dgii.callsTo('recepcionfc')).toHaveLength(5);
  });

  it('tries a rejected kind once per retry', async () => {
    rejectSummaries();
    await generateAll();

    const { progress } = await generateAll(true);

    expect(progress.phase).toBe('blocked');
    expect(dgii.callsTo('recepcionfc')).toHaveLength(2);
  });

  it('issues again what DGII stopped counting when it rejected a document', async () => {
    rejectSummaries();

    const { progress } = await generateAll();

    // The summaries, issued last, were rejected: DGII restarted the tests, so everything issued
    // before them was issued again, and only that counts.
    expect(progress.phase).toBe('blocked');
    expect(
      progress.requirements
        .filter(({ id }) => id !== '32_summary')
        .every(({ status, accepted, required }) => status === 'complete' && accepted === required),
    ).toBe(true);
    const invoices = await inTenant(() => EcfDocument.countDocuments({ documentType: '31' }));
    expect(invoices).toBe(8);
  });

  it('counts none of what was accepted before a rejection, while the kinds are issued again', async () => {
    await generateAll();
    const sevens = await inTenant(() =>
      EcfDocument.find({ documentType: '47' }).sort({ createdAt: 1, _id: 1 }),
    );
    await inTenant(() =>
      EcfDocument.updateOne({ _id: sevens.at(-1)!._id }, { status: 'rejected' }),
    );

    const { requirements } = (await state()).simulation;

    // Every document accepted before the rejected one no longer counts; those after it do.
    expect(requirements.find(({ id }) => id === '31')).toMatchObject({ accepted: 0 });
    expect(requirements.find(({ id }) => id === '47')).toMatchObject({ accepted: 0 });
    expect(requirements.find(({ id }) => id === '32_summary')).toMatchObject({ accepted: 4 });
  });

  describe('the consumer invoices DGII asks for once their summaries are accepted', () => {
    const pending = () => inTenant(() => certification.pendingSimulationInvoices());

    it('has none until DGII accepted the summaries', async () => {
      expect(await pending()).toEqual([]);
    });

    it('gives the full signed e-CF of each, once, in the order issued', async () => {
      await generateAll();

      const invoices = await pending();

      expect(invoices).toHaveLength(4);
      for (const { fileName, xml } of invoices) {
        expect(fileName).toMatch(new RegExp(`^${RNC}E32\\d{10}\\.xml$`));
        expect(verifiesXmlSignature(xml, certificate.certificateDer)).toBe(true);
        expect(xml).toContain('<ECF');
      }
      await inTenant(() => certification.simulationInvoiceUploaded(invoices[0]!.id));
      await inTenant(() => certification.simulationInvoiceUploaded(invoices[0]!.id));
      expect((await pending()).map(({ id }) => String(id))).toEqual(
        invoices.slice(1).map(({ id }) => String(id)),
      );
    });

    it('gives only the accepted ones when a rejection made them be issued again', async () => {
      rejectSummaries();
      await generateAll();
      dgii.rfceAnswer = { codigo: 1, estado: 'Aceptado', mensajes: [], secuenciaUtilizada: true };
      await generateAll(true);

      const invoices = await pending();

      expect(invoices).toHaveLength(4);
    });
  });

  describe('the printed representations DGII asks for after the simulation (step 5)', () => {
    const printed = () => inTenant(() => certification.simulationPrintedRepresentations());

    it('renders a PDF of the latest accepted document of each kind, within the portal’s 10 MB', async () => {
      await generateAll();

      const files = await printed();

      expect(files.map(({ id }) => id)).toEqual(SIMULATION_REQUIREMENTS.map(({ id }) => id));
      for (const { fileName, pdf } of files) {
        expect(fileName).toMatch(new RegExp(`^${RNC}E\\d{2}\\d{10}\\.pdf$`));
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      }
      const size = files.reduce((sum, { pdf }) => sum + pdf.length, 0);
      expect(size).toBeLessThan(10 * 1024 * 1024);
      const latest = await inTenant(() =>
        EcfDocument.find({ documentType: '45' }).sort({ createdAt: -1, _id: -1 }),
      );
      expect(files.find(({ id }) => id === '45')!.fileName).toBe(
        latest[0]!.fileName.replace('.xml', '.pdf'),
      );
    });

    it('refuses while a kind has no accepted document', async () => {
      rejectSummaries();
      await generateAll();

      const error = await rejection(printed());

      expect(error.status).toBe(409);
      expect(error.message).toContain('comprobante aceptado');
    });
  });

  it('says why DGII did not take a document', async () => {
    dgii.refuseNext = { service: 'recepcion', status: 400, body: 'Token inválido' };

    const error = await rejection(advanceSimulation());

    expect(error.status).toBe(502);
    expect(error.code).toBe('DGII_ERROR');
  });

  it('refuses outside DGII’s certification environment', async () => {
    await inTenant(() => Organization.updateOne({ _id: organizationId }, { ambiente: 'testecf' }));
    const elsewhere = await rejection(advanceSimulation());
    expect(elsewhere.message).toContain('certificación');
    expect(await inTenant(() => EcfDocument.countDocuments())).toBe(0);
  });
});

describe('state, as the stages go', () => {
  beforeEach(() => start());

  /** Issues a document of `type` at certecf, with DGII having accepted it. */
  async function issueAccepted(type: (typeof ECF_TYPES)[number]) {
    const document = await inTenant(() =>
      issuing.issue({ draft: draftFor(RNC, type), actor: ACTOR }),
    );
    await inTenant(() => EcfDocument.updateOne({ _id: document._id }, { status: 'accepted' }));
    return document;
  }

  it('counts what the Organization issued at certecf and DGII accepted, by kind', async () => {
    const first = await issueAccepted('31');
    const latest = await issueAccepted('31');
    await issueAccepted('32');

    const { requirements } = (await state()).simulation;

    expect(requirements.find(({ id }) => id === '31')).toEqual({
      id: '31',
      required: 4,
      accepted: 2,
      status: 'pending',
      messages: [],
      documentId: String(latest._id),
    });
    expect(first._id).not.toEqual(latest._id);
    // The sample consumer invoice is above DOP 250,000 or below it; one of the two counted it.
    const consumer = requirements.filter(({ id }) => id.startsWith('32'));
    expect(consumer.reduce((sum, { accepted }) => sum + accepted, 0)).toBe(1);
  });

  it('does not count documents issued elsewhere, or not accepted', async () => {
    await inTenant(() => issuing.issue({ draft: draftFor(RNC, '31'), actor: ACTOR }));
    // An issued document never changes its environment, so this goes round the model.
    await EcfDocument.collection.updateMany(
      {},
      { $set: { environment: 'testecf', status: 'accepted' } },
    );
    await inTenant(() => issuing.issue({ draft: draftFor(RNC, '31'), actor: ACTOR }));

    expect((await state()).simulation.requirements.every(({ accepted }) => accepted === 0)).toBe(
      true,
    );
  });

  it('marks the data tests done only when DGII accepted every document and the Organization uploaded the invoices', async () => {
    await importData();
    await sendAll('data');

    const sent = (await state()).stages.find(({ stage }) => stage === 'data_tests')!;
    expect(sent.confirmations).toEqual([{ key: 'consumer_invoices_uploaded', done: false }]);
    expect(sent.status).not.toBe('done');

    await inTenant(() => certification.confirm('consumer_invoices_uploaded', true, userId));

    expect((await state()).stages.find(({ stage }) => stage === 'data_tests')).toMatchObject({
      confirmations: [{ key: 'consumer_invoices_uploaded', done: true }],
    });
  });
});
