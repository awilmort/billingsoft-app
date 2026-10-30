import { ECF_TYPES, SIMULATION_REQUIREMENTS } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { TestClock } from '../../../test/app';
import type { TestP12 } from '../../../test/certificates';
import {
  approvalRow,
  CONSUMER_ENCF,
  dataSetSheets,
  INVOICE_ENCF,
  keepSimulationDataSet,
  summaryRow,
} from '../../../test/certificationSets';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer, createUser } from '../../../test/fixtures';
import { draftFor, issuingServices } from '../../../test/issuing';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { xlsxOf } from '../../../test/xlsx';
import { runWithTenant } from '../../tenancy/tenantContext';
import { AppError } from '../../lib/errors';
import { createSecretBox } from '../../lib/secretBox';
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
import {
  PortalAuthError,
  PortalError,
  type PortalClient,
  type PortalSession,
} from './portalClient';
import { createSimulation } from './simulation';

useTestDatabase();

const RNC = '131000001';
const ACTOR = 'system:certification-test';
const logger = pino({ level: 'silent' });
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

let clock: TestClock;
let dgii: FakeDgii;
let custody: CertificateCustody;
let certification: Certification;
let issuing: ReturnType<typeof issuingServices>['issuing'];
let sequences: ReturnType<typeof issuingServices>['sequences'];
let organizationId: Types.ObjectId;
let certificate: TestP12;
let userId: Types.ObjectId;
let secrets: ReturnType<typeof createSecretBox>;
/** What DGII's certification portal does next: the session `signIn` yields, or the error it throws. */
let portal: { signIn: Mock<PortalClient['signIn']> };
let portalSession: { [K in keyof PortalSession]: Mock<PortalSession[K]> };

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
  secrets = createSecretBox(Buffer.alloc(32, 7).toString('base64'));
  portalSession = {
    currentStep: vi.fn<PortalSession['currentStep']>().mockResolvedValue(1),
    exportApplication: vi
      .fn<PortalSession['exportApplication']>()
      .mockResolvedValue(
        `<?xml version="1.0"?><Postulacion><RNCContribuyente>${RNC}</RNCContribuyente></Postulacion>`,
      ),
    submitApplication: vi.fn<PortalSession['submitApplication']>().mockResolvedValue(undefined),
  };
  portal = { signIn: vi.fn<PortalClient['signIn']>().mockResolvedValue(portalSession) };
  certification = createCertification({
    ecfSigning: createEcfSigning({ custody, now: clock.now }),
    custody,
    clients,
    sequences,
    simulation: createSimulation({ invoicing, transmission }),
    portal,
    secrets,
    providerRnc: '131918794',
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
    certification.importSet(set, base64(xlsxOf(sheets as Parameters<typeof xlsxOf>[0])), ACTOR),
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
        providerRnc: '131918794',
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
  it('is guided before the Organization chooses', async () => {
    expect(await state()).toMatchObject({ mode: 'guided', hasPortalPassword: false });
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

  it('cannot be switched before starting', async () => {
    const error = await rejection(inTenant(() => certification.setMode('automated')));

    expect(error.status).toBe(409);
  });
});

describe('savePortalPassword', () => {
  const stored = () => CertificationRecord.findOne().select('+portalPassword');

  it('keeps the password sealed, and says so without revealing it', async () => {
    await start('automated');

    await inTenant(() => certification.savePortalPassword('Portal-Clave-1'));

    expect((await state()).hasPortalPassword).toBe(true);
    const sealed = (await inTenant(stored))!.portalPassword!;
    expect(sealed).not.toContain('Portal-Clave-1');
    expect(secrets.decrypt(sealed)).toBe('Portal-Clave-1');
    expect(JSON.stringify(await state())).not.toContain('Portal-Clave-1');
  });

  it('replaces the password kept', async () => {
    await start('automated');
    await inTenant(() => certification.savePortalPassword('first-1A-pass'));

    await inTenant(() => certification.savePortalPassword('second-2B-pass'));

    expect(secrets.decrypt((await inTenant(stored))!.portalPassword!)).toBe('second-2B-pass');
  });

  it('cannot be kept before starting', async () => {
    const error = await rejection(inTenant(() => certification.savePortalPassword('x')));

    expect(error.status).toBe(409);
  });
});

describe('advanceAutomation', () => {
  const automate = () => inTenant(() => certification.advanceAutomation(ACTOR));
  const startAutomated = async () => {
    await start('automated');
    await inTenant(() => certification.savePortalPassword('Portal-Clave-1'));
  };

  it('refuses until the Organization started, and chose the automated way', async () => {
    expect((await rejection(automate())).status).toBe(409);
    await start('guided');
    expect((await rejection(automate())).status).toBe(409);
  });

  it('asks for the portal password when it has none', async () => {
    await start('automated');

    expect(await automate()).toEqual({ phase: 'needs_password' });
    expect(portal.signIn).not.toHaveBeenCalled();
  });

  it('signs in to the portal as the Organization, with the password it kept', async () => {
    await startAutomated();

    await automate();

    expect(portal.signIn).toHaveBeenCalledWith(RNC, 'Portal-Clave-1');
  });

  it('at step 1, generates the application, signs it with the certificate and uploads it', async () => {
    await startAutomated();

    const progress = await automate();

    expect(progress).toMatchObject({ phase: 'working', portalStep: 1 });
    expect(portalSession.exportApplication).toHaveBeenCalledWith({
      name: 'BillingSoft',
      version: '1',
      receptionUrl: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
      approvalUrl: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
      provider: { rnc: '131918794' },
    });
    const uploaded = portalSession.submitApplication.mock.calls[0]![0];
    expect(verifiesXmlSignature(uploaded, certificate.certificateDer)).toBe(true);
  });

  it('does not upload the application again while DGII processes it', async () => {
    await startAutomated();
    await automate();

    const progress = await automate();

    expect(progress).toMatchObject({ phase: 'waiting', portalStep: 1 });
    expect(portalSession.submitApplication).toHaveBeenCalledTimes(1);
  });

  it('uploads the application again when the portal stays at step 1 for too long', async () => {
    await startAutomated();
    await automate();
    clock.advance(6 * 60_000);

    const progress = await automate();

    expect(progress.phase).toBe('working');
    expect(portalSession.submitApplication).toHaveBeenCalledTimes(2);
  });

  it('says what it cannot do yet at a later step, and leaves the portal alone', async () => {
    await startAutomated();
    portalSession.currentStep.mockResolvedValue(2);

    const progress = await automate();

    expect(progress).toMatchObject({ phase: 'blocked', portalStep: 2 });
    expect(progress.message).toContain('paso 2');
    expect(portalSession.exportApplication).not.toHaveBeenCalled();
  });

  it('is complete when the portal is at its last step', async () => {
    await startAutomated();
    portalSession.currentStep.mockResolvedValue(15);

    expect(await automate()).toEqual({ phase: 'complete', portalStep: 15 });
    // The password is no longer needed, so it is not kept.
    expect((await state()).hasPortalPassword).toBe(false);
  });

  it('forgets a password the portal refuses, and asks for the right one', async () => {
    await startAutomated();
    portal.signIn.mockRejectedValue(new PortalAuthError('La DGII no aceptó la contraseña.'));

    const progress = await automate();

    expect(progress).toEqual({
      phase: 'needs_password',
      message: 'La DGII no aceptó la contraseña.',
    });
    expect((await state()).hasPortalPassword).toBe(false);
  });

  it('keeps the password when the portal fails for another reason, and says why', async () => {
    await startAutomated();
    portalSession.exportApplication.mockRejectedValue(
      new PortalError('El portal no generó el archivo: Representante desactualizado'),
    );

    const progress = await automate();

    expect(progress).toEqual({
      phase: 'blocked',
      message: 'El portal no generó el archivo: Representante desactualizado',
    });
    expect((await state()).hasPortalPassword).toBe(true);
    expect(portalSession.submitApplication).not.toHaveBeenCalled();
  });

  it('answers a portal that cannot be reached as a DGII error', async () => {
    await startAutomated();
    portal.signIn.mockRejectedValue(new TypeError('fetch failed'));

    const error = await rejection(automate());

    expect(error.status).toBe(502);
  });

  it('does not upload a file that is not the Organization’s', async () => {
    await startAutomated();
    portalSession.exportApplication.mockResolvedValue(
      '<?xml version="1.0"?><Postulacion><RNCContribuyente>101000002</RNCContribuyente></Postulacion>',
    );

    const error = await rejection(automate());

    expect(error.status).toBe(400);
    expect(portalSession.submitApplication).not.toHaveBeenCalled();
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

  it('signs the sworn declaration, which names the Organization', async () => {
    const declaration = `<DeclaracionJurada><Contribuyente><RNC>${RNC}</RNC></Contribuyente></DeclaracionJurada>`;

    const signed = await sign('declaration', declaration);

    expect(signed.fileName).toBe('declaracion-jurada-firmada.xml');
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

  it('refuses a declaration that does not name the Organization', async () => {
    const error = await rejection(
      sign('declaration', '<DeclaracionJurada><RNC>101000002</RNC></DeclaracionJurada>'),
    );

    expect(error.message).toContain('no es de la organización');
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
      inTenant(() =>
        certification.importSet('data', Buffer.from('hola').toString('base64'), ACTOR),
      ),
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
        certification.importSet('data', base64(xlsxOf(dataSetSheets('131000002'))), ACTOR),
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
    await keepSimulationDataSet(organizationId);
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

  it('issues every kind DGII asks for from the data set, until DGII accepted them all', async () => {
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
    // With the buyer of the data set's document of its type: here, its government entity.
    expect(documents.filter((d) => d.documentType === '45').map((d) => d.buyerRnc)).toEqual([
      '401000004',
      '401000004',
    ]);
    // The notes modify the invoices DGII accepted.
    const invoices = documents.filter((d) => d.documentType === '31').map((d) => d.encf);
    const notes = documents.filter((d) => d.documentType === '33' || d.documentType === '34');
    expect(notes).toHaveLength(3);
    expect(notes.every(({ referencedNcf }) => invoices.includes(referencedNcf!))).toBe(true);
    expect((await state()).stages.find(({ stage }) => stage === 'simulation')?.status).toBe('done');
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

  it('says why DGII did not take a document', async () => {
    dgii.refuseNext = { service: 'recepcion', status: 400, body: 'Token inválido' };

    const error = await rejection(advanceSimulation());

    expect(error.status).toBe(502);
    expect(error.code).toBe('DGII_ERROR');
  });

  it('refuses without DGII’s data set, or outside DGII’s certification environment', async () => {
    await inTenant(() => SetDocument.deleteMany({}));
    const noSet = await rejection(advanceSimulation());
    expect(noSet.status).toBe(409);
    expect(noSet.message).toContain('set de la DGII');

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
