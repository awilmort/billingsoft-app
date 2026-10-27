import { ECF_TYPE_RULES, ECF_TYPES, type EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES } from '../../../test/ecfInvoices';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer, createOrganization } from '../../../test/fixtures';
import { draftFor, issuingServices, lineTotalling } from '../../../test/issuing';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import type { TestP12 } from '../../../test/certificates';
import type { Logger } from '../../lib/logger';
import { runWithTenant } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  SigningRefusedError,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { securityCode } from '../ecf/rfce';
import { Sequence } from '../sequences/sequence.model';
import {
  NoSequenceAvailableError,
  SequenceRangeError,
  type Sequences,
} from '../sequences/sequences.service';
import { EcfDocument } from './ecfDocument.model';
import type { Issuing } from './issuing.service';

useTestDatabase();

const ACTOR = 'user:test';
const RNC = '131000001';

let logger: Logger;
let clock: TestClock;
let custody: CertificateCustody;
let sequences: Sequences;
let issuing: Issuing;
let organizationId: Types.ObjectId;
let certificate: TestP12;

beforeEach(async () => {
  logger = pino({ level: 'silent' });
  clock = new TestClock(new Date('2026-10-22T14:05:09Z'));
  custody = createCertificateCustody({ dataKeys: new LocalDataKeys(), logger, now: clock.now });
  ({ sequences, issuing } = issuingServices(custody, logger, clock.now));
  ({ organizationId, certificate } = await createIssuer(custody, new FakeDgii(), RNC));
});

const inTenant = <T>(fn: () => Promise<T>, org = organizationId) => runWithTenant(org, fn);

/** Records a range; `expiresOn: null` records one without expiry. */
const record = (
  rangeStart: number,
  rangeEnd: number,
  expiresOn: string | null = '2027-12-31',
  documentType: EcfType = '31',
) =>
  inTenant(() =>
    sequences.record({ documentType, rangeStart, rangeEnd, expiresOn: expiresOn ?? undefined }),
  );

const issue = (
  type: EcfType = '31',
  lines?: Parameters<typeof draftFor>[2],
  org = organizationId,
) => inTenant(() => issuing.issue({ draft: draftFor(RNC, type, lines), actor: ACTOR }), org);

const stored = () => inTenant(() => EcfDocument.find().sort({ encf: 1 }).lean());

describe('record', () => {
  it('refuses a range overlapping one already recorded for the same type', async () => {
    await record(1, 100);

    await expect(record(100, 200)).rejects.toThrow(SequenceRangeError);
    await expect(record(50, 60)).rejects.toThrow(SequenceRangeError);
    await expect(record(101, 200)).resolves.toMatchObject({ rangeStart: 101 });
    await expect(record(1, 100, null, '32')).resolves.toMatchObject({ documentType: '32' });
  });

  it('requires a type 31 range’s expiry date', async () => {
    await expect(record(1, 100, null)).rejects.toThrow(/expiresOn/);
  });
});

describe('issue', () => {
  it('numbers, signs and stores a type 31 from its authorized range', async () => {
    await record(41, 1_000, '2027-12-31');

    const document = await issue('31');

    expect(document.toObject()).toMatchObject({
      documentType: '31',
      encf: 'E310000000041',
      issuedOn: '2026-10-22',
      buyerRnc: '101000002',
      buyerName: 'Hotel Ejemplo, S.A.',
      fileName: `${RNC}E310000000041.xml`,
      status: 'signed',
      retainUntil: new Date('2036-10-22T00:00:00Z'),
      issuedBy: ACTOR,
    });
    expect(document.total.toString()).toBe('2950.00');
    expect(document.summaryXml).toBeUndefined();
    expect(document.xml).toContain(
      '<FechaVencimientoSecuencia>31-12-2027</FechaVencimientoSecuencia>',
    );
    expect(document.securityCode).toBe(securityCode(document.xml));
    expect(await dgiiXsdErrors('31', document.xml, { signed: true })).toEqual([]);
    expect(verifiesXmlSignature(document.xml, certificate.certificateDer)).toBe(true);
  });

  it.each(ECF_TYPES)(
    'numbers, signs and stores a type %s, valid against its schema as signed',
    async (type) => {
      const { sequenceExpires } = ECF_TYPE_RULES[type];
      await record(1, 100, sequenceExpires ? '2027-12-31' : null, type);

      const document = await issue(type);

      expect(document.toObject()).toMatchObject({
        documentType: type,
        encf: `E${type}0000000001`,
        fileName: `${RNC}E${type}0000000001.xml`,
        status: 'signed',
      });
      expect(document.xml.includes('<FechaVencimientoSecuencia>31-12-2027')).toBe(sequenceExpires);
      expect(await dgiiXsdErrors(type, document.xml, { signed: true })).toEqual([]);
      expect(verifiesXmlSignature(document.xml, certificate.certificateDer)).toBe(true);
    },
  );

  it('stores what a note references, and documents without a named buyer', async () => {
    await record(1, 100, null, '34');
    await record(1, 100, '2027-12-31', '43');

    const note = await issue('34');
    const expense = await issue('43');

    expect(note.referencedNcf).toBe('E310000000001');
    expect(expense.buyerName).toBeUndefined();
    expect(expense.referencedNcf).toBeUndefined();
  });

  it('stores a type 32 under DOP 250,000 with its signed summary (RFCE)', async () => {
    await record(1, 100, null, '32');

    const document = await issue('32', MIXED_RATES);

    expect(document.encf).toBe('E320000000001');
    expect(await dgiiXsdErrors('32', document.xml, { signed: true })).toEqual([]);
    expect(await dgiiXsdErrors('RFCE', document.summaryXml!, { signed: true })).toEqual([]);
    expect(verifiesXmlSignature(document.summaryXml!, certificate.certificateDer)).toBe(true);
    expect(document.summaryXml).toContain(
      `<CodigoSeguridadeCF>${document.securityCode}</CodigoSeguridadeCF>`,
    );
  });

  it('stores a type 32 of DOP 250,000 or more without a summary: DGII receives it in full', async () => {
    await record(1, 100, null, '32');

    expect((await issue('32', lineTotalling(250_000))).summaryXml).toBeUndefined();
  });

  it('gives N parallel issues exactly N consecutive e-NCFs, one document each', async () => {
    await record(1, 1_000);

    await Promise.all(Array.from({ length: 20 }, () => issue('31')));

    expect((await stored()).map((d) => d.encf)).toEqual(
      Array.from({ length: 20 }, (_, i) => `E31${String(i + 1).padStart(10, '0')}`),
    );
  });

  it('uses the range expiring first, then the next once it runs out', async () => {
    await record(1_001, 2_000, '2028-12-31');
    await record(1, 2, '2027-12-31');

    for (let i = 0; i < 3; i++) await issue('31');

    expect((await stored()).map((d) => d.encf)).toEqual([
      'E310000000001',
      'E310000000002',
      'E310000001001',
    ]);
    expect((await stored())[2]!.xml).toContain('<FechaVencimientoSecuencia>31-12-2028');
  });

  it.each([
    [
      'used up',
      async () => {
        await record(1, 1);
        await issue('31');
      },
    ],
    ['expired', () => record(1, 100, '2026-10-21')],
    ['missing', () => Promise.resolve()],
  ])('refuses clearly when the only range is %s', async (_case, setup) => {
    await setup();

    const error = await issue('31').catch((err: unknown) => err);

    expect(error).toBeInstanceOf(NoSequenceAvailableError);
    expect((error as Error).message).toBe(
      'No active, unexpired e-NCF range with numbers left for type 31',
    );
  });

  it('consumes no number and stores nothing when the document cannot be signed', async () => {
    const unsigned = await createOrganization('131000009');
    await runWithTenant(unsigned, () =>
      sequences.record({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 10,
        expiresOn: '2027-12-31',
      }),
    );
    const draft = draftFor('131000009', '31');

    await expect(
      runWithTenant(unsigned, () => issuing.issue({ draft, actor: ACTOR })),
    ).rejects.toThrow(SigningRefusedError);

    const [range] = await runWithTenant(unsigned, () => Sequence.find().lean());
    expect(range!.next).toBe(1);
    expect(await runWithTenant(unsigned, () => EcfDocument.countDocuments())).toBe(0);
  });

  it('warns once when a range runs low, and once when it is used up', async () => {
    await record(1, 20);
    const warn = vi.spyOn(logger, 'warn');

    for (let i = 0; i < 20; i++) await issue('31');

    // 10% of 20 numbers: the warning comes as the 18th leaves 2.
    expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
      expect.objectContaining({ alert: 'sequence_low', encf: 'E310000000018', remaining: 2 }),
      expect.objectContaining({ alert: 'sequence_exhausted', encf: 'E310000000020', remaining: 0 }),
    ]);
  });
});

describe('the document store', () => {
  it('answers “all documents of Organization X” with exactly X’s, complete', async () => {
    const other = await createIssuer(custody, new FakeDgii(), '131000002');
    await record(1, 100);
    await runWithTenant(other.organizationId, () =>
      sequences.record({
        documentType: '31',
        rangeStart: 1,
        rangeEnd: 100,
        expiresOn: '2027-12-31',
      }),
    );
    for (let i = 0; i < 3; i++) await issue('31');
    await runWithTenant(other.organizationId, () =>
      issuing.issue({ draft: draftFor('131000002', '31'), actor: ACTOR }),
    );

    expect((await stored()).map((d) => [d.encf, String(d.organizationId)])).toEqual([
      ['E310000000001', String(organizationId)],
      ['E310000000002', String(organizationId)],
      ['E310000000003', String(organizationId)],
    ]);
    expect(await runWithTenant(other.organizationId, () => EcfDocument.countDocuments())).toBe(1);
  });
});
