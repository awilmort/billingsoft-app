import { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock, TestOutbox } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { draftFor, issuingServices } from '../../../test/issuing';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { EcfDocument } from '../documents/ecfDocument.model';
import { createIssuing, type Issuing } from '../documents/issuing.service';
import { Organization } from '../organizations/organization.model';
import { createEntitlements } from './entitlements.service';

useTestDatabase();

const logger = pino({ level: 'silent' });
const RNC = '131000001';
const ACTOR = 'user:test';
const DAY = 24 * 60 * 60_000;

let clock: TestClock;
let outbox: TestOutbox;
let issuing: Issuing;
let organizationId: Types.ObjectId;
let issuerId: string | null = null;
let fake = 0;

const build = (enforced: boolean) => {
  const dgii = new FakeDgii();
  dgii.now = clock.now;
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  const { sequences, ecfSigning } = issuingServices(custody, logger, clock.now);
  const entitlements = createEntitlements({
    logger,
    now: clock.now,
    emailSender: outbox,
    appOrigin: 'http://app.test',
    issuer: { organizationId: () => Promise.resolve(issuerId) },
    enforced,
  });
  issuing = createIssuing({ sequences, ecfSigning, logger, now: clock.now, entitlements });
  return { custody, dgii, sequences };
};

const setup = async (enforced = true, ambiente = 'ecf') => {
  const { custody, dgii, sequences } = build(enforced);
  ({ organizationId } = await createIssuer(custody, dgii, RNC));
  // DGII authorizes ranges per environment: the Organization is put in its own before they are.
  await Organization.updateOne({ _id: organizationId }, { $set: { ambiente } });
  await runWithTenant(organizationId, () =>
    sequences.record({ documentType: '31', rangeStart: 1, rangeEnd: 100, expiresOn: '2027-12-31' }),
  );
};

/** The Organization as BillingSoft charges it: Esencial (300 transactions), in production. */
const organization = (fields: Record<string, unknown>) =>
  Organization.updateOne({ _id: organizationId }, { $set: { plan: 'essential', ...fields } });

/** `count` documents already issued to production in the period of the term (10 Oct to 10 Nov). */
const issuedBefore = (count: number, on = '2026-10-15', trial = false) =>
  EcfDocument.collection.insertMany(
    Array.from({ length: count }, () => ({
      organizationId,
      encf: `E31FAKE${++fake}`,
      environment: 'ecf',
      issuedOn: on,
      ...(trial && { trial: true }),
    })),
  );

const PAID = {
  term: {
    anchorAt: new Date('2026-10-10T04:00:00Z'),
    periodMonths: 1,
    periods: 1,
    paidThrough: new Date('2026-11-10T04:00:00Z'),
  },
};

const issue = () =>
  runWithTenant(organizationId, () => issuing.issue({ draft: draftFor(RNC, '31'), actor: ACTOR }));

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (err) {
    return err as { status: number; code: string; message: string };
  }
  throw new Error('It was not refused');
};

beforeEach(() => {
  clock = new TestClock(new Date('2026-10-22T14:05:09Z'));
  outbox = new TestOutbox();
  issuerId = null;
});

describe('an Organization with nothing paid', () => {
  it('works through its trial', async () => {
    await setup();
    await organization({ trialEndsAt: new Date(clock.now().getTime() + 5 * DAY) });

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('cannot issue once its trial ended, and is told to subscribe', async () => {
    await setup();
    await organization({ trialEndsAt: new Date(clock.now().getTime() - DAY) });

    const err = await refusal(issue());

    expect(err).toMatchObject({ status: 402, code: 'PAYMENT_REQUIRED' });
    expect(err.message).toContain('prueba gratuita terminó');
    expect(await EcfDocument.collection.countDocuments()).toBe(0);
  });

  it('cannot issue to the test environment either: it has to subscribe to keep working', async () => {
    await setup(true, 'testecf');
    await organization({ trialEndsAt: new Date(clock.now().getTime() - DAY) });

    expect(await refusal(issue())).toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });
});

describe('an Organization whose plan costs nothing', () => {
  const FREE = { discount: { kind: 'percent', value: 100 } };

  it('issues with nothing paid and no trial: it owes nothing, so there is nothing to lapse', async () => {
    await setup();
    await organization(FREE);

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('still has the plan’s transactions to use, and buys more when they are gone', async () => {
    await setup();
    await organization(FREE);
    // With no payment to date it from, its transactions count from the day it signed up.
    await Organization.collection.updateOne(
      { _id: organizationId },
      { $set: { createdAt: new Date('2026-10-01T12:00:00Z') } },
    );
    await issuedBefore(300, '2026-10-05');

    expect(await refusal(issue())).toMatchObject({ status: 402, code: 'QUOTA_EXCEEDED' });

    await Organization.updateOne({ _id: organizationId }, { $set: { packBalance: 1 } });
    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('is stopped by an operator’s lock, which is not about payment', async () => {
    await setup();
    await organization({
      ...FREE,
      lock: { reason: 'operator', at: new Date(), by: 'ops@billingsoft.net' },
    });

    expect(await refusal(issue())).toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });

  it('is locked like anyone once its discount no longer covers the price', async () => {
    await setup();
    await organization({ discount: { kind: 'percent', value: 50 } });

    expect(await refusal(issue())).toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });
});

describe('a lock', () => {
  const lockedBy = (reason: 'overdue' | 'operator') => ({
    lock: { reason, at: new Date(), by: 'ops@billingsoft.net' },
  });

  it.each([
    ['overdue', 'no hemos confirmado el pago'],
    ['operator', 'fue bloqueada por BillingSoft'],
  ] as const)('stops an Organization that paid by card, locked as %s', async (reason, text) => {
    await setup();
    await organization({ ...PAID, ...lockedBy(reason) });
    await issuedBefore(1);

    const err = await refusal(issue());

    expect(err).toMatchObject({ status: 402, code: 'PAYMENT_REQUIRED' });
    expect(err.message).toContain(text);
  });

  it('stops an Organization that pays by transfer, which has no term to run out', async () => {
    await setup();
    await organization({ billing: { manual: true }, ...lockedBy('overdue') });

    expect(await refusal(issue())).toMatchObject({ code: 'PAYMENT_REQUIRED' });
    expect(await EcfDocument.collection.countDocuments()).toBe(0);
  });

  it('stops a partner’s customer when its partner is locked, not otherwise', async () => {
    await setup();
    const partner = await Organization.create({
      razonSocial: 'Socio',
      rnc: '131000777',
      plan: 'partner',
    });
    await Organization.collection.updateOne(
      { _id: organizationId },
      { $set: { plan: 'pro', partnerId: partner._id, externalRef: 'x' } },
    );
    expect((await issue()).encf).toMatch(/^E31/);

    await Organization.updateOne({ _id: partner._id }, lockedBy('operator'));

    expect(await refusal(issue())).toMatchObject({ code: 'PAYMENT_REQUIRED' });
  });

  it('lets the Organization in again once lifted', async () => {
    await setup();
    await organization({ ...PAID, ...lockedBy('operator') });
    await refusal(issue());

    await Organization.updateOne({ _id: organizationId }, { $unset: { lock: 1 } });

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('blocks nothing where enforcement is off', async () => {
    await setup(false);
    await organization({ ...PAID, ...lockedBy('operator') });

    expect((await issue()).encf).toMatch(/^E31/);
  });
});

describe('the trial’s documents', () => {
  const TRIAL = () => ({ trialEndsAt: new Date(clock.now().getTime() + 5 * DAY) });
  // The trial's period counts from the day it signed up.
  const signedUp = () =>
    Organization.collection.updateOne(
      { _id: organizationId },
      { $set: { createdAt: new Date('2026-10-20T12:00:00Z') } },
    );

  it('are 20 to production, whatever the plan includes, then it is told to subscribe', async () => {
    await setup();
    await organization(TRIAL());
    await signedUp();
    await issuedBefore(19, '2026-10-22', true);

    expect((await issue()).encf).toMatch(/^E31/); // the 20th

    const err = await refusal(issue());
    expect(err).toMatchObject({ status: 402, code: 'QUOTA_EXCEEDED' });
    expect(err.message).toContain('20 documentos');
    expect(err.message).toContain('Suscríbase');
  });

  it('never use a bought transaction: there is nothing to buy before subscribing', async () => {
    await setup();
    await organization({ ...TRIAL(), packBalance: 5 });
    await signedUp();
    await issuedBefore(20, '2026-10-22', true);

    expect(await refusal(issue())).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect((await Organization.findById(organizationId))!.packBalance).toBe(5);
  });

  it('are marked when issued, and a document issued after paying is not', async () => {
    await setup();
    await organization(TRIAL());
    await signedUp();
    const onTrial = await issue();
    expect(
      (await runWithTenant(organizationId, () => EcfDocument.findById(onTrial.id)))!.trial,
    ).toBe(true);

    await Organization.updateOne(
      { _id: organizationId },
      { $set: PAID, $unset: { trialEndsAt: 1 } },
    );
    const paid = await issue();
    expect(
      (await runWithTenant(organizationId, () => EcfDocument.findById(paid.id)))!.trial,
    ).toBeUndefined();
  });

  it('never count against the transactions of the plan once it pays, the day it pays included', async () => {
    await setup();
    // 300 documents issued on the trial (more than the limit, as if the limit had been raised)
    // would use up all of Esencial's 300 transactions if they counted.
    await issuedBefore(300, '2026-10-22', true);
    await organization({
      ...PAID,
      term: { ...PAID.term, anchorAt: new Date('2026-10-22T04:00:00Z') },
    });

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('are not limited in DGII’s test and certification environments, so certification can be completed', async () => {
    await setup(true, 'testecf');
    await organization(TRIAL());
    await EcfDocument.collection.insertMany(
      Array.from({ length: 50 }, () => ({
        organizationId,
        encf: `E31FAKE${++fake}`,
        environment: 'testecf',
        issuedOn: '2026-10-22',
      })),
    );

    expect((await issue()).encf).toMatch(/^E31/);
  });
});

describe('an Organization with a paid term', () => {
  it('works while the term runs', async () => {
    await setup();
    await organization(PAID);

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('keeps working for the grace days after the term, while the payment is retried', async () => {
    await setup();
    await organization(PAID);
    clock.advance(20 * DAY); // 11 Nov: the term ended on the 10th

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('is locked after them, with its documents untouched', async () => {
    await setup();
    await organization(PAID);
    await issue();
    clock.advance(25 * DAY); // 16 Nov

    const err = await refusal(issue());

    expect(err).toMatchObject({ status: 402, code: 'PAYMENT_REQUIRED' });
    expect(err.message).toContain('no está al día');
    expect(await EcfDocument.collection.countDocuments()).toBe(1);
  });
});

describe('the transactions of its plan', () => {
  it('stops issuing at the last one, and says to buy more', async () => {
    await setup();
    await organization(PAID);
    await issuedBefore(300);

    const err = await refusal(issue());

    expect(err).toMatchObject({ status: 402, code: 'QUOTA_EXCEEDED' });
    expect(err.message).toContain('Compre más transacciones');
  });

  it('issues past it with the ones it bought, one each, and stops when they run out', async () => {
    await setup();
    await organization({ ...PAID, packBalance: 2 });
    await issuedBefore(300);

    await issue();
    expect((await Organization.findById(organizationId))!.packBalance).toBe(1);
    await issue();
    expect((await Organization.findById(organizationId))!.packBalance).toBe(0);

    expect(await refusal(issue())).toMatchObject({ code: 'QUOTA_EXCEEDED' });
  });

  it('gives a bought transaction back when the document could not be issued', async () => {
    await setup();
    await organization({ ...PAID, packBalance: 1 });
    await issuedBefore(300);

    const draft = draftFor(RNC, '31');
    await expect(
      runWithTenant(organizationId, () =>
        issuing.issue({ draft: { ...draft, lines: [] }, actor: ACTOR }),
      ),
    ).rejects.toThrow();

    expect((await Organization.findById(organizationId))!.packBalance).toBe(1);
  });

  it('counts a new period from each monthly anniversary of the day it paid', async () => {
    await setup();
    await organization(PAID);
    await issuedBefore(300);
    await organization({
      term: { ...PAID.term, periods: 2, paidThrough: new Date('2026-12-10T04:00:00Z') },
    });
    clock.advance(20 * DAY); // 11 Nov: a new period began on the 10th

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('does not count the test and certification environments, and never blocks them for it', async () => {
    await setup(true, 'testecf');
    await organization(PAID);
    await EcfDocument.collection.insertMany(
      Array.from({ length: 300 }, () => ({
        organizationId,
        encf: `E31FAKE${++fake}`,
        environment: 'testecf',
        issuedOn: '2026-10-15',
      })),
    );

    expect((await issue()).encf).toMatch(/^E31/);
  });
});

describe('the warnings', () => {
  const warnings = () =>
    outbox.messages.filter((m) => /transacciones de BillingSoft/.test(m.subject));

  beforeEach(async () => {
    await setup();
    await organization({ ...PAID, email: 'hotel@example.com' });
  });

  it('are sent at 80, 90 and 100% of its transactions, each once', async () => {
    await issuedBefore(239);
    await issue(); // the 240th: 80%
    expect(warnings().map((m) => m.subject)).toEqual([
      'Ha usado el 80% de sus transacciones de BillingSoft',
    ]);
    expect(warnings()[0]!.to).toBe('hotel@example.com');

    await issue(); // 241st: still 80%
    expect(warnings()).toHaveLength(1);

    await issuedBefore(28); // 269 issued
    await issue(); // 270th: 90%
    expect(warnings()).toHaveLength(2);

    await issuedBefore(29); // 299
    await issue(); // 300th: 100%
    expect(warnings().at(-1)!.subject).toBe('Se agotaron sus transacciones de BillingSoft');
    expect(warnings()).toHaveLength(3);
  });

  it('start again in the next period', async () => {
    await issuedBefore(239);
    await issue();
    expect(warnings()).toHaveLength(1);

    clock.advance(20 * DAY); // 11 Nov: the next period
    await organization({
      term: { ...PAID.term, periods: 2, paidThrough: new Date('2026-12-10T04:00:00Z') },
    });
    await EcfDocument.collection.deleteMany({});
    await issuedBefore(239, '2026-11-11');
    await issue();

    expect(warnings()).toHaveLength(2);
  });
});

describe('who is not bound by it', () => {
  it('issues whatever it has used when enforcement is off', async () => {
    await setup(false);
    await organization({});
    await issuedBefore(400);

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('does not bind BillingSoft’s own Organization', async () => {
    await setup();
    issuerId = String(organizationId);
    await organization({});

    expect((await issue()).encf).toMatch(/^E31/);
  });

  it('does not bind a partner’s customer, a partner or a custom plan', async () => {
    await setup();
    await organization({ plan: 'custom' });
    expect((await issue()).encf).toMatch(/^E31/);
    await organization({ plan: 'partner' });
    expect((await issue()).encf).toMatch(/^E31/);
    await Organization.collection.updateOne(
      { _id: organizationId },
      { $set: { plan: 'essential', partnerId: new Types.ObjectId() } },
    );
    expect((await issue()).encf).toMatch(/^E31/);
  });
});
