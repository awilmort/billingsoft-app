import mongoose, { type Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import type { TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { draftFor, issuingServices } from '../../../test/issuing';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { createDgiiClients } from '../dgii/clients';
import { DgiiRequestError } from '../dgii/http';
import { EcfDocument } from '../documents/ecfDocument.model';
import type { Issuing } from '../documents/issuing.service';
import {
  createTransmission,
  DocumentNotSubmittableError,
} from '../transmission/transmission.service';
import { allocateSequenceNumber } from './sequence.allocator';
import { Organization } from '../organizations/organization.model';
import { Sequence } from './sequence.model';
import { SequenceAnnulment } from './sequenceAnnulment.model';
import {
  AnnulmentRefusedError,
  createAnnulments,
  type AnnulmentRange,
  type Annulments,
} from './annulment.service';
import type { Sequences } from './sequences.service';

useTestDatabase();

const logger = pino({ level: 'silent' });
const RNC = '131000001';
const ACTOR = 'user:test';

let clock: TestClock;
let dgii: FakeDgii;
let annulments: Annulments;
let issuing: Issuing;
let sequences: Sequences;
let submit: (documentId: Types.ObjectId) => Promise<unknown>;
let organizationId: Types.ObjectId;
let certificate: TestP12;
let sequenceId: Types.ObjectId;

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-22T14:05:09Z'));
  dgii = new FakeDgii();
  dgii.now = clock.now;
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  const clients = createDgiiClients({ custody, now: clock.now, fetch: dgii.fetch });
  annulments = createAnnulments({
    clients,
    custody,
    logger,
    now: clock.now,
  });
  ({ issuing, sequences } = issuingServices(custody, logger, clock.now));
  const transmission = createTransmission({
    clients,
    logger,
    now: clock.now,
  });
  submit = (documentId) => inTenant(() => transmission.submit({ documentId, actor: ACTOR }));
  ({ organizationId, certificate } = await createIssuer(custody, dgii, RNC));
  sequenceId = (
    await inTenant(() =>
      sequences.record({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 100,
        expiresOn: '2027-12-31',
      }),
    )
  )._id;
});

const inTenant = <T>(fn: () => Promise<T>) => runWithTenant(organizationId, fn);

const issue = () => inTenant(() => issuing.issue({ draft: draftFor(RNC, '31'), actor: ACTOR }));

const annul = (...ranges: [from: number, to: number][]) =>
  inTenant(() =>
    annulments.annul({
      ranges: ranges.map(([from, to]): AnnulmentRange => ({ documentType: '31', from, to })),
      actor: ACTOR,
    }),
  );

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => [],
    (err: unknown) => {
      if (err instanceof AnnulmentRefusedError) return err.problems;
      throw err;
    },
  );

const sequence = () => inTenant(async () => (await Sequence.findById(sequenceId).lean())!);
const statusOf = (encf: string) =>
  inTenant(async () => (await EcfDocument.findOne({ encf }).lean())!.status);
const allocateNext = () =>
  inTenant(() =>
    mongoose.connection.transaction((session) =>
      allocateSequenceNumber(sequenceId, session, clock.now()),
    ),
  );

describe('annul, in the DGII environment the Organization is in', () => {
  it('does not find a range authorized in another environment', async () => {
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });

    const problems = await refusal(annul([10, 19]));

    expect(problems).toEqual([
      'E310000000010–E310000000019 is not within one range authorized to this Organization',
    ]);
    expect(dgii.callsTo('anulacionrangos')).toEqual([]);
  });
});

describe('annul', () => {
  it('cancels numbers never used, with a signed ANECF, and allocation skips them', async () => {
    const annulment = await annul([10, 19], [40, 40]);

    const [call] = dgii.callsTo('anulacionrangos');
    expect(call).toMatchObject({ rnc: RNC, path: 'operaciones/anularrango' });
    expect(await dgiiXsdErrors('ANECF', call!.xml!, { signed: true })).toEqual([]);
    expect(verifiesXmlSignature(call!.xml!, certificate.certificateDer)).toBe(true);
    expect(annulment.toObject()).toMatchObject({
      environment: 'testecf',
      count: 11,
      outcome: 'annulled',
      xml: call!.xml,
      fileName: call!.fileName,
      annulledBy: ACTOR,
      dgiiResponse: { code: '1', messages: ['Las secuencias fueron anuladas correctamente'] },
    });
    expect((await sequence()).annulled).toEqual([
      { from: 10, to: 19 },
      { from: 40, to: 40 },
    ]);
    // 1–9 are free, then 20 follows: 10–19 were cancelled.
    for (let i = 0; i < 9; i++) await allocateNext();
    expect(await allocateNext()).toBe(20);
    expect(
      (await inTenant(() => SigningEvent.find({ documentRef: 'ANECF 11 e-NCF' }).lean())).length,
    ).toBe(1);
  });

  it('cancels documents signed but never sent, which can then never be sent', async () => {
    const first = await issue();
    await issue();

    await annul([1, 1]);

    expect(await statusOf('E310000000001')).toBe('annulled');
    expect(await statusOf('E310000000002')).toBe('signed');
    await expect(submit(first._id)).rejects.toThrow(DocumentNotSubmittableError);
  });

  it('cancels a range that runs from unsent documents into numbers never used', async () => {
    await issue();
    await issue();

    await annul([2, 5]);

    expect(await statusOf('E310000000002')).toBe('annulled');
    expect((await sequence()).annulled).toEqual([{ from: 3, to: 5 }]);
    expect(await allocateNext()).toBe(6);
  });

  it('refuses a range with a document already sent to DGII, before asking DGII', async () => {
    const sent = await issue();
    await issue();
    await submit(sent._id);

    expect(await refusal(annul([1, 2]))).toEqual([
      'E310000000001–E310000000002 includes documents already sent to DGII or cancelled (E310000000001): a sent document is voided with a credit note',
    ]);
    expect(dgii.callsTo('anulacionrangos')).toEqual([]);
    // Nothing was reserved.
    expect(await statusOf('E310000000002')).toBe('signed');
  });

  it.each([
    [
      'numbers outside every authorized range',
      [[95, 105]],
      'E310000000095–E310000000105 is not within one range authorized to this Organization',
    ],
    [
      'a range that ends before it starts',
      [[9, 3]],
      'E310000000009–E310000000003 ends before it starts',
    ],
    [
      'the same numbers twice',
      [
        [1, 5],
        [5, 9],
      ],
      'E310000000005–E310000000009 is given twice',
    ],
  ] as [string, [number, number][], string][])('refuses %s', async (_case, ranges, problem) => {
    expect(await refusal(annul(...ranges))).toContain(problem);
    expect(dgii.callsTo('anulacionrangos')).toEqual([]);
  });

  it('refuses numbers already cancelled', async () => {
    await annul([10, 19]);

    expect(await refusal(annul([15, 25]))).toEqual([
      'E310000000015–E310000000025 includes numbers already cancelled',
    ]);
  });

  it('releases everything it reserved when DGII refuses', async () => {
    await issue();
    dgii.refuseNext = {
      service: 'anulacionrangos',
      status: 400,
      body: { mensajes: ['Las secuencias que está intentando anular han sido utilizadas'] },
    };

    await expect(annul([1, 10])).rejects.toBeInstanceOf(DgiiRequestError);

    expect(await statusOf('E310000000001')).toBe('signed');
    expect((await sequence()).annulled).toEqual([]);
    expect(await allocateNext()).toBe(2);
    expect(await inTenant(() => SequenceAnnulment.countDocuments())).toBe(0);
  });

  it('keeps the numbers reserved, for a person to check, when DGII does not confirm them all', async () => {
    dgii.annulmentAnswer = {
      codigo: '2',
      mensajes: [
        'Las secuencias fueron anuladas correctamente. Con excepción de las secuencias del detalle',
      ],
    };

    const annulment = await annul([10, 19]);

    expect(annulment.outcome).toBe('needs_review');
    expect((await sequence()).annulled).toEqual([{ from: 10, to: 19 }]);
  });
});
