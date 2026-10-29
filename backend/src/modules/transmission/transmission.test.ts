import { ECF_TYPES, type EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { MIXED_RATES } from '../../../test/ecfInvoices';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { draftFor, issuingServices, lineTotalling, recordRanges } from '../../../test/issuing';
import { runWithTenant, TenantIsolationError } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { createDgiiClients } from '../dgii/clients';
import { DgiiRequestError } from '../dgii/http';
import { createDocumentEvents, type DocumentStatusChange } from '../documents/documentEvents';
import { EcfDocument } from '../documents/ecfDocument.model';
import type { Issuing } from '../documents/issuing.service';
import type { EcfInvoiceLine } from '../ecf/ecfInvoice';
import { Organization } from '../organizations/organization.model';
import { DgiiSubmission } from './dgiiSubmission.model';
import {
  createTransmission,
  DocumentNotSubmittableError,
  MAX_POLL_DELAY_MS,
  POLL_GIVE_UP_MS,
  type Transmission,
} from './transmission.service';

useTestDatabase();

const logger = pino({ level: 'silent' });
const ACTOR = 'user:test';

interface Issuer {
  organizationId: Types.ObjectId;
  rnc: string;
}

let clock: TestClock;
let dgii: FakeDgii;
let custody: CertificateCustody;
let issuing: Issuing;
let sequences: ReturnType<typeof issuingServices>['sequences'];
let transmission: Transmission;
let changes: DocumentStatusChange[];
let issuerA: Issuer;
let issuerB: Issuer;

async function issuer(rnc: string, sequences: Parameters<typeof recordRanges>[0]) {
  const { organizationId } = await createIssuer(custody, dgii, rnc);
  await recordRanges(sequences, organizationId);
  return { organizationId, rnc };
}

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-22T14:05:09Z'));
  dgii = new FakeDgii();
  dgii.now = clock.now;
  custody = createCertificateCustody({ dataKeys: new LocalDataKeys(), logger, now: clock.now });
  const services = issuingServices(custody, logger, clock.now);
  issuing = services.issuing;
  sequences = services.sequences;
  const documentEvents = createDocumentEvents();
  changes = [];
  transmission = createTransmission({
    clients: createDgiiClients({ custody, now: clock.now, fetch: dgii.fetch }),
    logger,
    now: clock.now,
    documentEvents,
  });
  issuerA = await issuer('131000001', services.sequences);
  issuerB = await issuer('131000002', services.sequences);
  for (const { organizationId } of [issuerA, issuerB]) {
    documentEvents.subscribe(String(organizationId), (change) => changes.push(change));
  }
});

/** Issues a document of `issuer`, in its tenant context. */
const issue = (issuer: Issuer, type: EcfType, lines?: EcfInvoiceLine[]) =>
  runWithTenant(issuer.organizationId, () =>
    issuing.issue({ draft: draftFor(issuer.rnc, type, lines), actor: ACTOR }),
  );

const submitIn = (issuer: Issuer, documentId: Types.ObjectId) =>
  runWithTenant(issuer.organizationId, () => transmission.submit({ documentId, actor: ACTOR }));

/** Issues a document and submits it. */
async function issueAndSubmit(issuer: Issuer, type: EcfType, lines?: EcfInvoiceLine[]) {
  const document = await issue(issuer, type, lines);
  return { document, submission: await submitIn(issuer, document._id) };
}

const submissions = (issuer: Issuer) =>
  runWithTenant(issuer.organizationId, () =>
    DgiiSubmission.find().sort({ createdAt: 1, _id: 1 }).lean(),
  );

const documentStatuses = (issuer: Issuer) =>
  runWithTenant(issuer.organizationId, async () =>
    (await EcfDocument.find().sort({ encf: 1 }).lean()).map((d) => d.status),
  );

/** Moves the clock to the first submission's next poll and runs the polling job. */
async function pollWhenDue(issuer: Issuer) {
  const [submission] = await submissions(issuer);
  clock.advance(submission!.nextPollAt!.getTime() - clock.now().getTime());
  return transmission.pollDue();
}

describe('submit', () => {
  it('sends a type 31 to Recepción exactly as stored, recording its TrackId to poll in 2 seconds', async () => {
    const { document, submission } = await issueAndSubmit(issuerA, '31');

    const [call] = dgii.callsTo('recepcion');
    expect(call).toMatchObject({
      fileName: '131000001E310000000001.xml',
      rnc: '131000001',
      xml: document.xml,
    });
    expect(submission.toObject()).toMatchObject({
      documentId: document._id,
      environment: 'testecf',
      encf: 'E310000000001',
      route: 'ecf',
      status: 'in_process',
      polls: 0,
      nextPollAt: new Date(clock.now().getTime() + 2_000),
      submittedBy: ACTOR,
      history: [{ at: clock.now(), dgiiStatus: 'received', messages: [] }],
    });
    expect(submission.trackId).toBeTruthy();
    expect(await documentStatuses(issuerA)).toEqual(['in_process']);
    expect(dgii.callsTo('recepcionfc')).toEqual([]);
  });

  it('sends a type 32 under DOP 250,000 as its stored summary (RFCE), with DGII’s verdict', async () => {
    const { document, submission } = await issueAndSubmit(issuerA, '32', MIXED_RATES);

    const [call] = dgii.callsTo('recepcionfc');
    expect(call).toMatchObject({
      host: 'fc.dgii.gov.do',
      fileName: '131000001E320000000001.xml',
      xml: document.summaryXml,
    });
    expect(submission.toObject()).toMatchObject({
      route: 'rfce',
      status: 'accepted',
      sequenceUsed: true,
      resolvedAt: clock.now(),
      history: [{ dgiiStatus: 'accepted' }],
    });
    expect(submission.trackId).toBeUndefined();
    expect(await documentStatuses(issuerA)).toEqual(['accepted']);
    expect(dgii.callsTo('recepcion')).toEqual([]);
  });

  // Every type but 32, whose summary goes to Recepción FC under DOP 250,000.
  it.each(ECF_TYPES.filter((type) => type !== '32'))(
    'sends a type %s in full to Recepción, and polls it to DGII’s verdict',
    async (type) => {
      const { document, submission } = await issueAndSubmit(issuerA, type);

      expect(dgii.callsTo('recepcion')).toMatchObject([{ xml: document.xml, rnc: issuerA.rnc }]);
      expect(submission.route).toBe('ecf');

      await pollWhenDue(issuerA);

      expect(await documentStatuses(issuerA)).toEqual(['accepted']);
      expect(dgii.callsTo('recepcionfc')).toEqual([]);
    },
  );

  it.each([250_000, 1_000_000])(
    'sends a type 32 of DOP %i in full, to Recepción',
    async (total) => {
      const { submission } = await issueAndSubmit(issuerA, '32', lineTotalling(total));

      expect(dgii.callsTo('recepcion')).toHaveLength(1);
      expect(dgii.callsTo('recepcionfc')).toEqual([]);
      expect(submission.route).toBe('ecf');
    },
  );

  it.each([
    [
      { codigo: 2, estado: 'Rechazado', mensajes: [{ codigo: '3', valor: 'e-NCF vencido' }] },
      'rejected',
    ],
    [{ codigo: 4, estado: 'Aceptado Condicional', mensajes: [] }, 'conditionally_accepted'],
    [{ codigo: 3, estado: 'En Proceso', mensajes: [] }, 'unresolved'],
  ])(
    'records an RFCE answered %o as %s, on the submission and the document',
    async (answer, status) => {
      dgii.rfceAnswer = { ...answer, secuenciaUtilizada: true };

      const { submission } = await issueAndSubmit(issuerA, '32');

      expect(submission.status).toBe(status);
      expect(submission.messages.map((m) => m.message)).toEqual(
        answer.mensajes.map((m) => m.valor),
      );
      expect(await documentStatuses(issuerA)).toEqual([status]);
    },
  );

  it('tells the Organization’s dashboards the document is in process, then its RFCE verdict', async () => {
    const { document } = await issueAndSubmit(issuerA, '32', MIXED_RATES);

    expect(changes).toEqual([
      expect.objectContaining({ documentId: String(document._id), status: 'in_process' }),
      expect.objectContaining({ documentId: String(document._id), status: 'accepted' }),
    ]);
  });

  it('tells the dashboards the document is signed again when DGII cannot be reached', async () => {
    const document = await issue(issuerA, '31');
    dgii.failNext = new TypeError('fetch failed');

    await expect(submitIn(issuerA, document._id)).rejects.toThrow('fetch failed');

    expect(changes.map(({ status }) => status)).toEqual(['in_process', 'signed']);
  });

  it('refuses a document that is not waiting to be sent, without calling DGII', async () => {
    const { document } = await issueAndSubmit(issuerA, '31');
    dgii.calls.length = 0;

    await expect(submitIn(issuerA, document._id)).rejects.toThrow(DocumentNotSubmittableError);
    // Another Organization's document is not found at all.
    const other = await issue(issuerB, '31');
    await expect(submitIn(issuerA, other._id)).rejects.toThrow(DocumentNotSubmittableError);
    expect(dgii.calls).toEqual([]);
  });

  it('leaves the document signed, to send later, when DGII cannot be reached', async () => {
    const document = await issue(issuerA, '31');
    dgii.failNext = new TypeError('fetch failed');

    await expect(submitIn(issuerA, document._id)).rejects.toThrow('fetch failed');
    expect(await documentStatuses(issuerA)).toEqual(['signed']);
    await expect(submitIn(issuerA, document._id)).resolves.toMatchObject({ route: 'ecf' });
  });

  it('refuses outside an Organization’s tenant context', async () => {
    const document = await issue(issuerA, '31');

    await expect(transmission.submit({ documentId: document._id, actor: ACTOR })).rejects.toThrow(
      TenantIsolationError,
    );
    expect(dgii.callsTo('recepcion')).toEqual([]);
  });

  it('passes DGII’s refusal on, keeping the document signed and recording nothing', async () => {
    const document = await issue(issuerA, '31');
    dgii.refuseNext = {
      service: 'recepcion',
      status: 400,
      body: { trackId: null, error: 'XML inválido' },
    };

    await expect(submitIn(issuerA, document._id)).rejects.toMatchObject(
      new DgiiRequestError(400, 'XML inválido'),
    );
    expect(await documentStatuses(issuerA)).toEqual(['signed']);
    expect(await submissions(issuerA)).toEqual([]);
  });
});

describe('pollDue', () => {
  it('asks only once a submission is due, and records DGII’s verdict on it and its document', async () => {
    const { submission } = await issueAndSubmit(issuerA, '31');
    dgii.results.set(submission.trackId!, [
      {
        codigo: 2,
        estado: 'Rechazado',
        secuenciaUtilizada: false,
        fechaRecepcion: '22/10/2026 10:05:09',
        mensajes: [{ valor: 'Firma inválida', codigo: 7 }],
      },
    ]);

    expect(await transmission.pollDue()).toBe(0);
    expect(await pollWhenDue(issuerA)).toBe(1);

    const [result] = await submissions(issuerA);
    expect(result).toMatchObject({
      status: 'rejected',
      sequenceUsed: false,
      dgiiReceivedAt: '22/10/2026 10:05:09',
      messages: [{ code: '7', message: 'Firma inválida' }],
      polls: 1,
      resolvedAt: clock.now(),
    });
    expect(result!.history.map((entry) => entry.dgiiStatus)).toEqual(['received', 'rejected']);
    expect(result!.nextPollAt).toBeUndefined();
    expect(await documentStatuses(issuerA)).toEqual(['rejected']);
    expect(changes.map(({ status }) => status)).toEqual(['in_process', 'rejected']);
    expect(await transmission.pollDue()).toBe(0);
  });

  it('keeps asking while DGII is processing or has no record yet, backing off to 5 minutes', async () => {
    const { submission } = await issueAndSubmit(issuerA, '31');
    const answers = [
      { codigo: 3, estado: 'En Proceso' },
      { codigo: 0, estado: 'No encontrado' },
      ...Array.from({ length: 8 }, () => ({ codigo: 3, estado: 'En Proceso' })),
      { codigo: 4, estado: 'Aceptado Condicional' },
    ];
    dgii.results.set(submission.trackId!, [...answers]);

    const waits: number[] = [];
    for (let poll = 1; poll < answers.length; poll++) {
      await pollWhenDue(issuerA);
      const [current] = await submissions(issuerA);
      waits.push(current!.nextPollAt!.getTime() - clock.now().getTime());
    }
    await pollWhenDue(issuerA);

    expect(waits).toEqual([4, 8, 16, 32, 64, 128, 256, 300, 300, 300].map((s) => s * 1_000));
    expect(MAX_POLL_DELAY_MS).toBe(300_000);
    const [result] = await submissions(issuerA);
    expect(result).toMatchObject({ status: 'conditionally_accepted', polls: answers.length });
    // Only answers that said something new are kept.
    expect(result!.history.map((entry) => entry.dgiiStatus)).toEqual([
      'received',
      'in_process',
      'not_found',
      'in_process',
      'conditionally_accepted',
    ]);
  });

  it('marks a submission and its document unresolved after 24 hours without a verdict', async () => {
    const { submission } = await issueAndSubmit(issuerA, '31');
    dgii.results.set(submission.trackId!, [{ codigo: 3, estado: 'En Proceso' }]);

    await pollWhenDue(issuerA);
    clock.advance(POLL_GIVE_UP_MS);
    await transmission.pollDue();

    const [result] = await submissions(issuerA);
    expect(result).toMatchObject({ status: 'unresolved', polls: 2, resolvedAt: clock.now() });
    expect(result!.nextPollAt).toBeUndefined();
    expect(await documentStatuses(issuerA)).toEqual(['unresolved']);
  });

  it('leaves the rest for the next run when DGII cannot be reached, losing nothing', async () => {
    await issueAndSubmit(issuerA, '31');
    await issueAndSubmit(issuerA, '31');
    clock.advance(2_000);

    dgii.failNext = new TypeError('fetch failed');
    expect(await transmission.pollDue()).toBe(1);
    expect((await submissions(issuerA)).map((s) => [s.status, s.polls])).toEqual([
      ['in_process', 1],
      ['in_process', 0],
    ]);

    clock.advance(4_000);
    expect(await transmission.pollDue()).toBe(2);
    expect((await submissions(issuerA)).map((s) => s.status)).toEqual(['accepted', 'accepted']);
    expect(await documentStatuses(issuerA)).toEqual(['accepted', 'accepted']);
  });

  it('polls each Organization’s submissions with that Organization’s own DGII session', async () => {
    await issueAndSubmit(issuerA, '31');
    await issueAndSubmit(issuerB, '31');
    clock.advance(2_000);

    expect(await transmission.pollDue()).toBe(2);

    // DGII answers "not found" to a TrackId asked about with another taxpayer's token.
    expect((await submissions(issuerA)).map((s) => s.status)).toEqual(['accepted']);
    expect((await submissions(issuerB)).map((s) => s.status)).toEqual(['accepted']);
    const polls = dgii.callsTo('consultaresultado');
    expect(polls.map((call) => call.rnc).sort()).toEqual(['131000001', '131000002']);
  });

  it('polls each submission once, even with two polling jobs running at the same time', async () => {
    for (let i = 0; i < 3; i++) await issueAndSubmit(issuerA, '31');
    clock.advance(2_000);

    const polled = await Promise.all([transmission.pollDue(), transmission.pollDue()]);

    expect(polled[0] + polled[1]).toBe(3);
    expect(dgii.callsTo('consultaresultado')).toHaveLength(3);
  });

  describe('in the DGII environment the Organization is in', () => {
    /** Moves the Organization to another environment, where DGII authorized it numbers of its own. */
    async function moveTo(issuer: Issuer, ambiente: 'testecf' | 'certecf') {
      await Organization.updateOne({ _id: issuer.organizationId }, { ambiente });
      await recordRanges(sequences, issuer.organizationId);
    }

    it('sends a document to the environment it was issued for, and polls it there', async () => {
      await moveTo(issuerA, 'certecf');

      const { document, submission } = await issueAndSubmit(issuerA, '31');
      await pollWhenDue(issuerA);

      expect(document.environment).toBe('certecf');
      expect(submission.environment).toBe('certecf');
      expect(dgii.callsTo('recepcion').map((call) => call.environment)).toEqual(['certecf']);
      expect(dgii.callsTo('consultaresultado').map((call) => call.environment)).toEqual([
        'certecf',
      ]);
    });

    it('keeps a document at the environment it was issued for when the Organization moves on', async () => {
      const document = await issue(issuerA, '31');
      await moveTo(issuerA, 'certecf');

      const submission = await submitIn(issuerA, document._id);

      expect(submission.environment).toBe('testecf');
      expect(dgii.callsTo('recepcion').map((call) => call.environment)).toEqual(['testecf']);
    });

    it('keeps each Organization’s documents apart', async () => {
      await moveTo(issuerB, 'certecf');

      await issueAndSubmit(issuerA, '31');
      await issueAndSubmit(issuerB, '31');

      expect(dgii.callsTo('recepcion').map((call) => [call.rnc, call.environment])).toEqual([
        ['131000001', 'testecf'],
        ['131000002', 'certecf'],
      ]);
    });
  });
});
